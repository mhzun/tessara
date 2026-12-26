#!/usr/bin/env bash
# Stage 3 — server: backend container, mesh-peer, frontend build, 1Panel sites + HTTPS.
set -uo pipefail
. "$(dirname "$0")/lib.sh"
stage_begin stage3-server

log "===== stage3 server ====="

# ── 1) backend image + container ───────────────────────────────────────────
log "building mesh-signal:latest"
docker build -t mesh-signal:latest "$MESH_SRC/backend" 2>&1 | tail -15
docker image inspect mesh-signal:latest >/dev/null 2>&1 || die "mesh-signal image missing"

docker rm -f mesh-signal >/dev/null 2>&1 || true
docker run -d --name mesh-signal --restart=unless-stopped -p 18080:8080 mesh-signal:latest >/dev/null || die "docker run failed"

ok=0
for i in $(seq 1 30); do
  if curl -sS --max-time 5 http://127.0.0.1:18080/healthz 2>/dev/null | grep -q '"ok"'; then ok=1; break; fi
  sleep 2
done
if [ "$ok" != "1" ]; then
  docker logs --tail 40 mesh-signal 2>&1 | tee -a "$MESH_LOG" >&2
  die "backend is not healthy on 127.0.0.1:18080"
fi
log "backend healthy on 127.0.0.1:18080"

# ── 2) headless acceptance peer ────────────────────────────────────────────
log "publishing mesh-peer (self-contained linux-x64)"
docker run --rm -v "$MESH_SRC":/src -w /src mcr.microsoft.com/dotnet/sdk:8.0 \
  dotnet publish engine/MeshPeer/MeshPeer.csproj -c Release -r linux-x64 --self-contained true -o /src/out/peer 2>&1 | tail -12
[ -x "$PEER_BIN" ] || die "mesh-peer was not produced at $PEER_BIN"
log "mesh-peer ready: $PEER_BIN"

# ── 3) frontend build ──────────────────────────────────────────────────────
log "building the vue3 frontend"
docker run --rm -v "$MESH_SRC/frontend":/app -w /app node:20-alpine \
  sh -lc 'npm install --no-audit --no-fund && npm run build' 2>&1 | tail -15
[ -f "$MESH_SRC/frontend/dist/index.html" ] || die "frontend dist/index.html is missing"
log "frontend built: $(du -sh "$MESH_SRC/frontend/dist" | cut -f1)"

# ── 4) 1Panel sites ────────────────────────────────────────────────────────
create_site() {  # create_site <domain> <static|proxy> <proxy-url>
  local domain="$1" type="$2" proxy="$3"
  local id payload resp
  id=$(site_id "$domain")
  if [ -n "$id" ]; then
    log "site $domain already exists (id=$id)"
    echo "$id"
    return 0
  fi

  if [ "$type" = "proxy" ]; then
    payload=$(jq -nc --arg d "$domain" --arg p "$proxy" --argjson gid "$SITE_GROUP_ID" '{
      type:"proxy", alias:$d, webSiteGroupID:$gid, appType:"new", proxy:$p, proxyType:"",
      IPV6:false, remark:"mesh-signal backend", enableSSL:false,
      domains:[{domain:$d, port:80, ssl:false, allowFirewall:false}]}')
  else
    payload=$(jq -nc --arg d "$domain" --argjson gid "$SITE_GROUP_ID" '{
      type:"static", alias:$d, webSiteGroupID:$gid, appType:"new", siteDir:"/",
      IPV6:false, remark:"mesh-app static site", enableSSL:false,
      domains:[{domain:$d, port:80, ssl:false, allowFirewall:false}]}')
  fi

  resp=$(panel_call POST /websites "$payload")
  log "create $type site $domain -> $(printf '%s' "$resp" | head -c 300)"

  for i in $(seq 1 30); do
    id=$(site_id "$domain")
    [ -n "$id" ] && break
    sleep 2
  done
  [ -n "$id" ] || die "site $domain was not created"
  echo "$id"
}

enable_https() {  # enable_https <site-id> <domain>
  local id="$1" domain="$2" payload resp
  payload=$(jq -nc --argjson id "$id" --argjson ssl "$SSL_ID" '{
    websiteId:$id, enable:true, websiteSSLId:$ssl, type:"existed",
    httpConfig:"HTTPToHTTPS", httpsPorts:[443], SSLProtocol:["TLSv1.2","TLSv1.3"], hsts:false}')
  resp=$(panel_call POST "/websites/$id/https" "$payload")
  # never log the certificate payload (it carries the private key)
  log "https $domain -> $(printf '%s' "$resp" | jq -c '{code,message,enable:.data.enable,httpConfig:.data.httpConfig,sslId:.data.SSL.id}' 2>/dev/null || echo ok)"
}

app_id=$(create_site "$APP_HOST" static "")
api_id=$(create_site "$API_HOST" proxy "http://127.0.0.1:18080")

# The openresty container only mounts /opt/1panel/www, so the served directory has to live there.
# /opt/mesh/app is the application directory required by the spec and is a symlink to it.
site_dir="/opt/1panel/www/sites/$APP_HOST/index"
mkdir -p "$site_dir" /opt/mesh
if [ -e "$MESH_APP_DIR" ] && [ ! -L "$MESH_APP_DIR" ]; then rm -rf "$MESH_APP_DIR"; fi
if [ ! -L "$MESH_APP_DIR" ]; then ln -s "$site_dir" "$MESH_APP_DIR"; fi
find "$site_dir" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
cp -r "$MESH_SRC/frontend/dist/." "$site_dir/"
log "dist published to $MESH_APP_DIR -> $site_dir ($(ls "$site_dir" | tr '\n' ' '))"

enable_https "$app_id" "$APP_HOST"
enable_https "$api_id" "$API_HOST"

ok=0
for i in $(seq 1 40); do
  health=$(curl -sS --max-time 15 "https://$API_HOST/healthz" 2>/dev/null || true)
  front=$(http_code "https://$APP_HOST/")
  if printf '%s' "$health" | grep -q '"ok"' && [ "$front" = "200" ]; then ok=1; break; fi
  sleep 4
done
[ "$ok" = "1" ] || die "public endpoints are not ready (api=$health app=$front)"
log "https://$API_HOST/healthz -> $health"
log "https://$APP_HOST/ -> HTTP $front"

stage_end stage3-server
