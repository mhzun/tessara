#!/usr/bin/env bash
# Shared helpers for the mesh deploy pipeline. Sourced by every stage script.
set -uo pipefail

MESH_SRC="${MESH_SRC:-/opt/mesh-src}"
MESH_APP_DIR="${MESH_APP_DIR:-/opt/mesh/app}"
MESH_OUT="${MESH_OUT:-/opt/mesh-src/out}"
MESH_LOG="${MESH_LOG:-/tmp/mesh-deploy.log}"
PANEL_BASE="${PANEL_BASE:-https://1p.example.com/api/v2}"
PANEL_KEY="${PANEL_KEY:-}"
CF_TOKEN="${CF_TOKEN:-}"
CF_ACCOUNT="${CF_ACCOUNT:-}"
ZONE_NAME="${ZONE_NAME:-example.com}"
ZONE_ID="${ZONE_ID:-}"
RELAY_HOST="${RELAY_HOST:-relay.example.com}"
API_HOST="${API_HOST:-api.example.com}"
APP_HOST="${APP_HOST:-app.example.com}"
SERVER_IP="${SERVER_IP:-203.0.113.10}"
SITE_GROUP_ID="${SITE_GROUP_ID:-1}"
SSL_ID="${SSL_ID:-2}"
PEER_BIN="${PEER_BIN:-$MESH_OUT/peer/mesh-peer}"
WORKER_NAME="${WORKER_NAME:-mesh-relay}"
PLAYWRIGHT_IMAGE="${PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v1.66.0-noble}"

mkdir -p "$(dirname "$MESH_LOG")" 2>/dev/null || true
touch "$MESH_LOG" 2>/dev/null || true

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*" | tee -a "$MESH_LOG" >&2; }
die() { log "FATAL: $*"; exit 1; }

panel_call() {
  local method="$1" path="$2" payload="${3:-}"
  local ts token
  ts=$(date +%s)
  token=$(printf '1panel:%s' "$ts" | openssl dgst -sha256 -hmac "$PANEL_KEY" -r | cut -d' ' -f1)
  if [ -n "$payload" ]; then
    curl -sS --max-time 120 -X "$method" -H 'Content-Type: application/json' \
      -H "1Panel-Token: $token" -H "1Panel-Timestamp: $ts" -d "$payload" "$PANEL_BASE$path"
  else
    curl -sS --max-time 120 -X "$method" -H 'Content-Type: application/json' \
      -H "1Panel-Token: $token" -H "1Panel-Timestamp: $ts" "$PANEL_BASE$path"
  fi
}

cf_api() {
  local method="$1" path="$2" payload="${3:-}"
  if [ -n "$payload" ]; then
    curl -sS --max-time 120 -X "$method" -H "Authorization: Bearer $CF_TOKEN" \
      -H 'Content-Type: application/json' -d "$payload" "https://api.cloudflare.com/client/v4$path"
  else
    curl -sS --max-time 120 -X "$method" -H "Authorization: Bearer $CF_TOKEN" \
      -H 'Content-Type: application/json' "https://api.cloudflare.com/client/v4$path"
  fi
}

http_code() { curl -sS -o /dev/null -w '%{http_code}' --max-time 25 "$1" 2>/dev/null || echo 000; }

retry() {
  local n="$1"; shift
  local i=1
  while [ "$i" -le "$n" ]; do
    if "$@"; then return 0; fi
    log "attempt $i/$n failed: $*"
    i=$((i + 1))
    sleep 3
  done
  return 1
}

ensure_disk() {
  local avail need=5368709120
  avail=$(df -PB1 / | awk 'NR==2{print $4}')
  if [ "${avail:-0}" -lt "$need" ]; then
    log "disk ${avail}B < 5GB, cleaning apt cache / journal / build cache"
    apt-get clean 2>/dev/null || true
    journalctl --vacuum-size=200M 2>/dev/null || true
    docker builder prune -af 2>/dev/null || true
    docker image prune -f 2>/dev/null || true
    avail=$(df -PB1 / | awk 'NR==2{print $4}')
  fi
  [ "${avail:-0}" -ge "$need" ] || die "not enough free disk: ${avail}B"
  log "disk available: ${avail}B"
}

site_id() {  # site_id <domain>
  panel_call GET /websites/list | jq -r --arg d "$1" '.data[] | select(.primaryDomain==$d) | .id' | head -1
}

STAGE_NAME=""
STAGE_START=0
stage_begin() { STAGE_NAME="$1"; STAGE_START=$(date +%s); log ">> $1 start"; }
stage_end() {
  local end
  end=$(date +%s)
  printf '%s %s %s\n' "$STAGE_NAME" "$STAGE_START" "$end" >> /tmp/mesh-stage-times.txt
  log "<< $STAGE_NAME done ($((end - STAGE_START))s)"
}
