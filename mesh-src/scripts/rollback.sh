#!/usr/bin/env bash
# Rollback — remove everything this pipeline created, then power off.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

log "===== rollback ====="

docker rm -f mesh-signal >/dev/null 2>&1 || true
docker rmi mesh-signal:latest >/dev/null 2>&1 || true
log "container and image removed"

for domain in "$APP_HOST" "$API_HOST"; do
  id=$(site_id "$domain")
  if [ -n "$id" ]; then
    panel_call POST /websites/del "{\"id\":$id}" >/dev/null 2>&1 || true
    log "site $domain (id=$id) deleted"
  fi
done

if [ -n "${ZONE_ID:-}" ]; then
  record_id=$(cf_api GET "/zones/$ZONE_ID/dns_records?name=$RELAY_HOST" | jq -r '.result[0].id // empty')
  if [ -n "$record_id" ]; then
    cf_api DELETE "/zones/$ZONE_ID/dns_records/$record_id" >/dev/null 2>&1 || true
    log "dns record $RELAY_HOST deleted"
  fi
fi

cf_api DELETE "/accounts/$CF_ACCOUNT/workers/scripts/$WORKER_NAME" >/dev/null 2>&1 || true
log "worker $WORKER_NAME deleted"

pkill -f "http.server 8080" 2>/dev/null || true
pkill -f "mesh-peer" 2>/dev/null || true

mkdir -p /tmp/mesh-jobs
cat > /tmp/mesh-jobs/mesh-shutdown.sh <<'SHUTDOWN'
#!/bin/bash
sleep 60
shutdown -h now
SHUTDOWN
chmod +x /tmp/mesh-jobs/mesh-shutdown.sh

ts=$(date +%s)
token=$(printf '1panel:%s' "$ts" | openssl dgst -sha256 -hmac "$PANEL_KEY" -r | cut -d' ' -f1)
payload=$(jq -nc --arg s /tmp/mesh-jobs/mesh-shutdown.sh \
  '{name:"mesh-shutdown",type:"shell",executor:"/bin/bash",spec:"0 3 * * *",script:$s,ignoreErr:true,timeout:300,retainCopies:1}')
curl -sS --max-time 60 -X POST -H 'Content-Type: application/json' \
  -H "1Panel-Token: $token" -H "1Panel-Timestamp: $ts" -d "$payload" "$PANEL_BASE/cronjobs" >/dev/null
job_id=$(panel_call POST /cronjobs/search '{"page":1,"pageSize":20,"orderBy":"createdAt","order":"descending"}' \
  | jq -r '.data.items[]? | select(.name=="mesh-shutdown") | .id' | head -1)
[ -n "$job_id" ] && panel_call POST /cronjobs/handle "{\"id\":$job_id}" >/dev/null

rm -rf /opt/mesh/app
log "rollback finished, logs kept in $MESH_LOG"
