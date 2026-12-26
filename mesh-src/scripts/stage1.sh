#!/usr/bin/env bash
# Stage 1 — preflight: 1Panel API, Cloudflare token, disk, and the "do not touch" baseline.
set -uo pipefail
. "$(dirname "$0")/lib.sh"
stage_begin stage1-preflight

log "===== stage1 preflight ====="

for attempt in 1 2 3; do
  resp=$(panel_call GET /dashboard/base/os)
  code=$(printf '%s' "$resp" | jq -r '.code // empty' 2>/dev/null)
  if [ "$code" = "200" ]; then break; fi
  log "1Panel API attempt $attempt failed: $(printf '%s' "$resp" | head -c 200)"
  sleep 5
done
[ "${code:-}" = "200" ] || die "1Panel API is not healthy"
log "1Panel ok: $(printf '%s' "$resp" | jq -c '.data | {os,platform,kernelVersion,diskSize}')"

for attempt in 1 2 3; do
  resp=$(cf_api GET "/accounts/$CF_ACCOUNT/tokens/verify")
  status=$(printf '%s' "$resp" | jq -r '.result.status // empty' 2>/dev/null)
  if [ "$status" = "active" ]; then break; fi
  log "cloudflare token attempt $attempt failed: $(printf '%s' "$resp" | head -c 200)"
  sleep 5
done
[ "${status:-}" = "active" ] || die "cloudflare token is not active"

ZONE_ID=$(cf_api GET "/zones?name=$ZONE_NAME" | jq -r '.result[0].id // empty')
[ -n "$ZONE_ID" ] || die "zone $ZONE_NAME not found"
log "cloudflare ok: account=$CF_ACCOUNT zone=$ZONE_NAME id=$ZONE_ID"

ensure_disk

# Baseline for acceptance G (existing sites + containers must not change).
docker ps --format '{{.Names}}|{{.State}}' | sort > /tmp/mesh-baseline-containers.txt
: > /tmp/mesh-baseline-sites.txt
for host in 1p.example.com bbs.example.com home.example.com pan.example.com; do
  printf '%s %s\n' "$host" "$(http_code "https://$host/")" >> /tmp/mesh-baseline-sites.txt
done
log "baseline containers: $(tr '\n' ' ' < /tmp/mesh-baseline-containers.txt)"
log "baseline sites: $(tr '\n' ' ' < /tmp/mesh-baseline-sites.txt)"

cat > /tmp/mesh-env.sh <<EOF
export ZONE_ID='$ZONE_ID'
EOF

stage_end stage1-preflight
log "stage1 done"
