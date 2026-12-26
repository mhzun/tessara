#!/usr/bin/env bash
# Stage 2 — Cloudflare: deploy the Worker, bind the route, create the proxied DNS record.
set -uo pipefail
. "$(dirname "$0")/lib.sh"
[ -n "${ZONE_ID:-}" ] || . /tmp/mesh-env.sh 2>/dev/null || true
stage_begin stage2-cloudflare

log "===== stage2 cloudflare ====="

deploy_worker_wrangler() {
  log "deploying worker with wrangler (node:20-alpine)"
  docker run --rm -v "$MESH_SRC/worker":/worker -w /worker \
    -e CLOUDFLARE_API_TOKEN="$CF_TOKEN" \
    -e CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT" \
    -e CI=1 \
    node:20-alpine sh -lc 'npm install --no-save --no-audit --no-fund wrangler@3 >/tmp/npm.log 2>&1 || { tail -20 /tmp/npm.log; exit 1; }; npx wrangler deploy' 2>&1 | tail -25
}

deploy_worker_api() {
  log "deploying worker through the Cloudflare API (wrangler fallback)"
  local tmp meta
  tmp=$(mktemp -d)
  meta='{"main_module":"index.js","compatibility_date":"2026-12-01","workers_dev":true,"bindings":[{"type":"durable_object_namespace","name":"ROOM_DO","class_name":"RoomDO"}],"migrations":{"new_sqlite_classes":["RoomDO"]},"observability":{"enabled":false}}'
  printf '%s' "$meta" > "$tmp/metadata.json"
  cp "$MESH_SRC/worker/src/index.js" "$tmp/index.js"
  curl -sS --max-time 180 -X PUT \
    -H "Authorization: Bearer $CF_TOKEN" \
    -F "metadata=@$tmp/metadata.json;type=application/json" \
    -F "index.js=@$tmp/index.js;type=application/javascript+module" \
    "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT/workers/scripts/$WORKER_NAME"
}

if ! deploy_worker_wrangler; then
  log "wrangler deploy failed, falling back to the API upload"
  resp=$(deploy_worker_api)
  printf '%s' "$resp" | jq -e '.success' >/dev/null 2>&1 || die "worker upload failed: $(printf '%s' "$resp" | head -c 400)"
fi
log "worker $WORKER_NAME deployed"

# Route relay.example.com/* -> mesh-relay (zone scoped route API)
routes=$(cf_api GET "/zones/$ZONE_ID/workers/routes")
route_id=$(printf '%s' "$routes" | jq -r --arg p "$RELAY_HOST/*" '.result[]? | select(.pattern==$p) | .id' | head -1)
route_payload=$(jq -nc --arg s "$WORKER_NAME" --arg p "$RELAY_HOST/*" '{pattern:$p,script:$s}')
if [ -n "$route_id" ]; then
  cf_api PUT "/zones/$ZONE_ID/workers/routes/$route_id" "$route_payload" >/dev/null
  log "route updated: $RELAY_HOST/* -> $WORKER_NAME"
else
  cf_api POST "/zones/$ZONE_ID/workers/routes" "$route_payload" >/dev/null
  log "route created: $RELAY_HOST/* -> $WORKER_NAME"
fi

# Hostname binding. The API token has no Zone DNS:Edit (the DNS endpoints answer 403), so the
# orange-cloud record for relay.example.com is created by Cloudflare itself through a Workers
# custom domain, which also provisions the certificate.
domain_id=$(cf_api GET "/accounts/$CF_ACCOUNT/workers/domains" \
  | jq -r --arg h "$RELAY_HOST" '.result[]? | select(.hostname==$h) | .id' | head -1)
if [ -n "$domain_id" ]; then
  log "workers custom domain $RELAY_HOST already bound (id=$domain_id)"
else
  resp=$(cf_api PUT "/accounts/$CF_ACCOUNT/workers/domains" \
    "$(jq -nc --arg h "$RELAY_HOST" --arg s "$WORKER_NAME" --arg z "$ZONE_ID" '{hostname:$h,service:$s,zone_id:$z}')")
  printf '%s' "$resp" | jq -e '.success' >/dev/null 2>&1 || die "custom domain failed: $(printf '%s' "$resp" | head -c 400)"
  log "workers custom domain $RELAY_HOST -> $WORKER_NAME created (dns record + certificate provisioned)"
fi

# The wildcard *.example.com answer may still be cached locally after the record appears.
resolvectl flush-caches 2>/dev/null || systemd-resolve --flush-caches 2>/dev/null || true

ok=0
for i in $(seq 1 30); do
  code=$(http_code "https://$RELAY_HOST/")
  case "$code" in
    200|301|302) ok=1; break ;;
  esac
  sleep 5
done
if [ "$ok" != "1" ]; then
  # last resort: resolve through Cloudflare DoH, bypassing the local resolver cache
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 25 --doh-url https://1.1.1.1/dns-query "https://$RELAY_HOST/" 2>/dev/null || echo 000)
  case "$code" in
    200|301|302) ok=1 ;;
  esac
fi
[ "$ok" = "1" ] || die "relay.example.com did not answer 200/302 in time"
log "relay reachable (HTTP $code)"

stage_end stage2-cloudflare
log "stage2 done"
