#!/usr/bin/env bash
# Stage 4 — acceptance A..G. Every check must be green, otherwise the pipeline rolls back.
set -uo pipefail
. "$(dirname "$0")/lib.sh"
stage_begin stage4-acceptance

log "===== stage4 acceptance ====="
: > /tmp/mesh-acceptance.txt
PASS=0
FAIL=0

pkill -f mesh-peer 2>/dev/null || true
sleep 1

record() {  # record <id> <name> <ok 0|1> <detail>
  local id="$1" name="$2" ok="$3" detail="$4"
  if [ "$ok" = "1" ]; then
    PASS=$((PASS + 1))
    log "PASS $id $name :: $detail"
  else
    FAIL=$((FAIL + 1))
    log "FAIL $id $name :: $detail"
  fi
  printf '%s\t%s\t%s\t%s\n' "$id" "$name" "$ok" "$detail" >> /tmp/mesh-acceptance.txt
}

num() { jq -r "$1 // 0" "$2" 2>/dev/null || echo 0; }

# ── A: backend health ──────────────────────────────────────────────────────
a=$(curl -sS --max-time 20 "https://$API_HOST/healthz" 2>/dev/null || true)
if printf '%s' "$a" | grep -q '"status":"ok"'; then record A "api healthz" 1 "$a"; else record A "api healthz" 0 "$a"; fi

# ── B: worker root ─────────────────────────────────────────────────────────
b=$(http_code "https://$RELAY_HOST/")
case "$b" in
  200|301|302) record B "relay root" 1 "HTTP $b" ;;
  *) record B "relay root" 0 "HTTP $b" ;;
esac

# ── tunnel service used by E ───────────────────────────────────────────────
# Port 8080 on this host is already published by an existing container (the home site's
# backend) and must not be touched, so the directory-listing service runs on 8081 and the
# tunnel still proves the "local service -> peer listener" path end to end.
TUNNEL_SRC_PORT="${TUNNEL_SRC_PORT:-8081}"
mkdir -p /tmp/mesh-tunnel-root
echo "mesh tunnel sample a" > /tmp/mesh-tunnel-root/a.txt
echo "mesh tunnel sample b" > /tmp/mesh-tunnel-root/b.txt
pkill -f "http.server $TUNNEL_SRC_PORT" 2>/dev/null || true
( cd /tmp/mesh-tunnel-root && nohup python3 -m http.server "$TUNNEL_SRC_PORT" --bind 127.0.0.1 >/tmp/mesh-http.log 2>&1 & )
sleep 1
log "tunnel source: http://127.0.0.1:$TUNNEL_SRC_PORT (directory listing)"

run_peers() {  # run_peers <tag> [extra peer args]
  local tag="$1"
  shift
  local room public peers hp gp hrc grc
  room=$(curl -sS --max-time 20 -X POST "https://$API_HOST/v1/rooms" | jq -r '.code // empty')
  [ -n "$room" ] || { printf ''; return 1; }
  public=$(printf '%s' "$room" | cut -d- -f1,2)
  rm -f "/tmp/mesh-peer-$tag-host.json" "/tmp/mesh-peer-$tag-guest.json" "/tmp/mesh-tunnel-$tag.html"

  "$PEER_BIN" --room "$room" --role host --frames 20 --interval 20 --duration 14 \
    --report "/tmp/mesh-peer-$tag-host.json" --tunnel-target "127.0.0.1:$TUNNEL_SRC_PORT" "$@" \
    > "/tmp/mesh-peer-$tag-host.log" 2>&1 &
  hp=$!
  sleep 2
  "$PEER_BIN" --room "$room" --role guest --frames 20 --interval 20 --duration 14 \
    --report "/tmp/mesh-peer-$tag-guest.json" --tunnel-listen 127.0.0.1:9090 "$@" \
    > "/tmp/mesh-peer-$tag-guest.log" 2>&1 &
  gp=$!

  sleep 9
  peers=$(curl -sS --max-time 15 "https://$RELAY_HOST/signal/$public" | jq -r '.count // 0')
  curl -sS --max-time 15 http://127.0.0.1:9090/ > "/tmp/mesh-tunnel-$tag.html" 2>/dev/null || true

  wait $hp
  hrc=$?
  wait $gp
  grc=$?
  printf '%s|%s|%s|%s' "$room" "$peers" "$hrc" "$grc"
}

# ── C: two peers, 20 audio frames each ─────────────────────────────────────
res=$(run_peers p2p)
room=${res%%|*}; rest=${res#*|}
do_peers=${rest%%|*}; rest=${rest#*|}
hrc=${rest%%|*}; grc=${rest#*|}

host_json=/tmp/mesh-peer-p2p-host.json
guest_json=/tmp/mesh-peer-p2p-guest.json
hpath=$(jq -r '.path // "None"' "$host_json" 2>/dev/null || echo None)
gpath=$(jq -r '.path // "None"' "$guest_json" 2>/dev/null || echo None)
hsent=$(num '.audio.sent' "$host_json"); hrecv=$(num '.audio.received' "$host_json")
gsent=$(num '.audio.sent' "$guest_json"); grecv=$(num '.audio.received' "$guest_json")
detail="room=$room doPeers=$do_peers host[$hpath sent=$hsent recv=$hrecv rc=$hrc] guest[$gpath sent=$gsent recv=$grecv rc=$grc]"
if [ "$do_peers" = "2" ] && [ "$hpath" = "P2P" ] && [ "$gpath" = "P2P" ] \
   && [ "$hsent" = "20" ] && [ "$gsent" = "20" ] && [ "$hrecv" -ge 18 ] && [ "$grecv" -ge 18 ]; then
  record C "two peers, 20 audio frames each" 1 "$detail"
else
  record C "two peers, 20 audio frames each" 0 "$detail"
  log "host log: $(tail -5 /tmp/mesh-peer-p2p-host.log 2>/dev/null | tr '\n' ' ')"
  log "guest log: $(tail -5 /tmp/mesh-peer-p2p-guest.log 2>/dev/null | tr '\n' ' ')"
fi

# ── E: tunnel local service -> peer listener ───────────────────────────────
tun_bytes=$(wc -c < /tmp/mesh-tunnel-p2p.html 2>/dev/null || echo 0)
gconn=$(num '.tunnel.listenConnections' "$guest_json")
hconn=$(num '.tunnel.targetConnections' "$host_json")
if grep -q "Directory listing" /tmp/mesh-tunnel-p2p.html 2>/dev/null && [ "$gconn" -ge 1 ] && [ "$hconn" -ge 1 ]; then
  record E "tunnel $TUNNEL_SRC_PORT -> 9090" 1 "directory listing, ${tun_bytes} bytes, guest_conn=$gconn host_conn=$hconn"
else
  record E "tunnel $TUNNEL_SRC_PORT -> 9090" 0 "bytes=$tun_bytes guest_conn=$gconn host_conn=$hconn head=$(head -c 120 /tmp/mesh-tunnel-p2p.html 2>/dev/null | tr '\n' ' ')"
fi

# ── D: block the direct path, expect Relay(CF) ─────────────────────────────
# Outbound UDP is dropped except DNS (queries and responses), so the STUN discovery and the
# hole punching fail while the signalling and the WebSocket relay (TCP 443) keep working.
log "blocking outbound UDP (DNS excluded) to force the relay fallback"
iptables -I OUTPUT -p udp -j DROP
iptables -I OUTPUT -p udp --dport 53 -j ACCEPT
iptables -I OUTPUT -p udp --sport 53 -j ACCEPT
nohup bash -c 'sleep 300; for r in "-p udp --sport 53 -j ACCEPT" "-p udp --dport 53 -j ACCEPT" "-p udp -j DROP"; do iptables -D OUTPUT $r 2>/dev/null || true; done' >/dev/null 2>&1 &
watchdog=$!

res=$(run_peers degraded)

for r in "-p udp --sport 53 -j ACCEPT" "-p udp --dport 53 -j ACCEPT" "-p udp -j DROP"; do
  iptables -D OUTPUT $r 2>/dev/null || true
done
kill "$watchdog" 2>/dev/null || true
remaining=$(iptables -S OUTPUT 2>/dev/null | grep -c 'udp' || true)

dhost=/tmp/mesh-peer-degraded-host.json
dguest=/tmp/mesh-peer-degraded-guest.json
dhpath=$(jq -r '.path // "None"' "$dhost" 2>/dev/null || echo None)
dgpath=$(jq -r '.path // "None"' "$dguest" 2>/dev/null || echo None)
dhrecv=$(num '.audio.received' "$dhost"); dgrecv=$(num '.audio.received' "$dguest")
ddetail="host[$dhpath recv=$dhrecv] guest[$dgpath recv=$dgrecv] udpRulesLeft=$remaining"
if [ "$dhpath" = "Relay(CF)" ] && [ "$dgpath" = "Relay(CF)" ] && [ "$dhrecv" -ge 18 ] && [ "$dgrecv" -ge 18 ] && [ "$remaining" = "0" ]; then
  record D "degraded to Relay(CF)" 1 "$ddetail"
else
  record D "degraded to Relay(CF)" 0 "$ddetail"
  log "host log: $(tail -5 /tmp/mesh-peer-degraded-host.log 2>/dev/null | tr '\n' ' ')"
  log "guest log: $(tail -5 /tmp/mesh-peer-degraded-guest.log 2>/dev/null | tr '\n' ' ')"
fi

# ── F: UI screenshot ───────────────────────────────────────────────────────
# The mcr playwright image ships the browsers but not the npm package, so install it once
# into a persistent directory and mount it into the check container.
log "running the playwright UI check"
mkdir -p "$MESH_OUT/pw"
if [ ! -d "$MESH_OUT/pw/node_modules/playwright" ]; then
  docker run --rm -v "$MESH_OUT/pw":/pw -w /pw "$PLAYWRIGHT_IMAGE" \
    sh -lc 'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --no-audit --no-fund playwright@1.66.0' \
    > /tmp/mesh-pw-install.log 2>&1 || log "playwright npm install failed: $(tail -3 /tmp/mesh-pw-install.log)"
fi
ui=$(docker run --rm --network host -v "$MESH_SRC/scripts":/scripts -v /tmp:/tmp \
  -v "$MESH_OUT/pw/node_modules":/node_modules \
  "$PLAYWRIGHT_IMAGE" sh -lc 'NODE_PATH=/node_modules node /scripts/ui-check.cjs https://app.example.com /tmp/mesh-ui.png' 2>&1 | tail -6)
ui_result=$(printf '%s' "$ui" | grep -o 'UI_RESULT .*' | head -1 | sed 's/^UI_RESULT //')
if [ -z "$ui_result" ]; then
  record F "ui screenshot" 0 "no result: $(printf '%s' "$ui" | tr '\n' ' ' | head -c 300)"
else
  ui_status=$(printf '%s' "$ui_result" | jq -r '.status // 0')
  ui_cards=$(printf '%s' "$ui_result" | jq -r '.cards // 0')
  ui_button=$(printf '%s' "$ui_result" | jq -r '.createButton // 0')
  ui_blur=$(printf '%s' "$ui_result" | jq -r '.styles.backdropFilter // ""')
  if [ "$ui_status" = "200" ] && [ "$ui_cards" -ge 1 ] && [ "$ui_button" -ge 1 ] && [ -f /tmp/mesh-ui.png ]; then
    record F "ui screenshot" 1 "status=$ui_status glassCards=$ui_cards createButton=$ui_button backdrop=$ui_blur screenshot=/tmp/mesh-ui.png"
  else
    record F "ui screenshot" 0 "status=$ui_status glassCards=$ui_cards createButton=$ui_button result=$ui_result"
  fi
fi

# ── G: existing sites and containers untouched ─────────────────────────────
# mesh-signal is the only container this pipeline adds, so it is excluded from both sides.
docker ps --format '{{.Names}}|{{.State}}' | sort > /tmp/mesh-final-containers.txt
grep -v '^mesh-signal|' /tmp/mesh-baseline-containers.txt > /tmp/mesh-baseline-existing.txt
grep -v '^mesh-signal|' /tmp/mesh-final-containers.txt > /tmp/mesh-final-existing.txt
: > /tmp/mesh-final-sites.txt
for host in 1p.example.com bbs.example.com home.example.com pan.example.com; do
  printf '%s %s\n' "$host" "$(http_code "https://$host/")" >> /tmp/mesh-final-sites.txt
done
if diff -q /tmp/mesh-baseline-existing.txt /tmp/mesh-final-existing.txt >/dev/null 2>&1 \
   && diff -q /tmp/mesh-baseline-sites.txt /tmp/mesh-final-sites.txt >/dev/null 2>&1; then
  record G "existing sites and containers untouched" 1 "$(tr '\n' ' ' < /tmp/mesh-final-sites.txt)"
else
  record G "existing sites and containers untouched" 0 "$(diff /tmp/mesh-baseline-existing.txt /tmp/mesh-final-existing.txt | tr '\n' ' '; diff /tmp/mesh-baseline-sites.txt /tmp/mesh-final-sites.txt | tr '\n' ' ')"
fi

pkill -f "http.server $TUNNEL_SRC_PORT" 2>/dev/null || true

log "acceptance summary: PASS=$PASS FAIL=$FAIL"
printf '%s %s\n' "$PASS" "$FAIL" > /tmp/mesh-acceptance-summary.txt
stage_end stage4-acceptance
[ "$FAIL" = "0" ] || exit 1
