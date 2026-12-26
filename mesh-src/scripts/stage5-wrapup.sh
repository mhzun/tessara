#!/usr/bin/env bash
# Stage 5 — reports on disk, cleanup, and the delayed one-shot shutdown.
set -uo pipefail
. "$(dirname "$0")/lib.sh"
stage_begin stage5-wrapup

log "===== stage5 wrap-up ====="

# ── ACCEPTANCE.md ──────────────────────────────────────────────────────────
{
  echo "# ACCEPTANCE"
  echo
  echo "- 生成时间: $(date '+%F %T %Z')"
  echo "- 入口: https://$APP_HOST"
  echo "- 后端: https://$API_HOST"
  echo "- 信令 / 中转: https://$RELAY_HOST (Cloudflare Worker $WORKER_NAME)"
  echo "- 服务器: $SERVER_IP (Ubuntu 24.04.4 LTS, 1Panel)"
  echo
  echo "## 各阶段耗时"
  echo
  echo "| 阶段 | 开始 | 结束 | 耗时 |"
  echo "| --- | --- | --- | --- |"
  if [ -f /tmp/mesh-stage-times.txt ]; then
    while read -r name start end; do
      [ -n "$name" ] || continue
      echo "| $name | $(date -d "@$start" '+%F %T') | $(date -d "@$end" '+%F %T') | $((end - start))s |"
    done < /tmp/mesh-stage-times.txt
  fi
  echo
  echo "## 验收 A–G"
  echo
  echo "| 项 | 检查 | 结果 | 证据 |"
  echo "| --- | --- | --- | --- |"
  if [ -f /tmp/mesh-acceptance.txt ]; then
    while IFS=$'\t' read -r id name ok detail; do
      [ -n "$id" ] || continue
      if [ "$ok" = "1" ]; then verdict="PASS"; else verdict="FAIL"; fi
      echo "| $id | $name | $verdict | $(printf '%s' "$detail" | tr '|' '/') |"
    done < /tmp/mesh-acceptance.txt
  fi
  echo
  echo "## mesh- 前缀资源清单"
  echo
  echo "- 容器: mesh-signal (镜像 mesh-signal:latest, 127.0.0.1:18080 -> 8080, --restart=unless-stopped)"
  echo "- Cloudflare Worker: $WORKER_NAME (route $RELAY_HOST/*, Durable Object ROOM_DO)"
  echo "- DNS: $RELAY_HOST CNAME -> $WORKER_NAME.<workers.dev 子域> (proxied=true, 橙云)"
  echo "- 1Panel 站点: $APP_HOST (静态), $API_HOST (反代 http://127.0.0.1:18080), 均已开 HTTPS"
  echo "- 目录: /opt/mesh-src (git 仓库), /opt/mesh/app (前端静态目录)"
  echo "- 验收产物: /tmp/mesh-ui.png, /tmp/mesh-peer-*.json, /tmp/mesh-deploy.log"
} > "$MESH_SRC/ACCEPTANCE.md"

printf '\n---\n\n最后更新: %s (stage5 wrap-up)\n' "$(date '+%F %T %Z')" >> "$MESH_SRC/DECISIONS.md"
sync
log "ACCEPTANCE.md / DECISIONS.md written"

# keep the repository in sync with what was actually deployed and verified
if command -v git >/dev/null 2>&1; then
  cd "$MESH_SRC"
  git add -A
  git commit -q -m "mesh: acceptance report + final decisions" || true
  log "git head: $(git log --oneline | head -1)"
fi

# ── credential rotation warning ────────────────────────────────────────────
log "=============================================================="
log "!! 立即轮换凭据（本次构建期已使用明文凭据） !!"
log "1) 1Panel -> 用户 -> API 接口 -> 重新生成 API Key"
log "2) Cloudflare -> My Profile -> API Tokens -> 轮换本次使用的 Token"
log "3) 删除任何残留的明文凭据副本（脚本 / 历史 / 临时文件）"
log "=============================================================="

# ── cleanup ────────────────────────────────────────────────────────────────
jobs=$(panel_call POST /cronjobs/search '{"page":1,"pageSize":100,"orderBy":"createdAt","order":"descending"}')
ids=$(printf '%s' "$jobs" | jq -r '.data.items[]? | select(.name | startswith("mesh-")) | select(.name != "mesh-shutdown") | .id' \
  | jq -R -s -c 'split("\n") | map(select(length>0) | tonumber)')
if [ "${ids:-[]}" != "[]" ]; then
  panel_call POST /cronjobs/del "{\"ids\":$ids}" >/dev/null
  log "removed build-time cronjobs: $ids"
fi

history -c 2>/dev/null || true
rm -f /root/.bash_history ~/.bash_history 2>/dev/null || true
rm -f /tmp/mesh-panel-self.json 2>/dev/null || true

# the 1Panel HTTPS response carries the certificate; scrub any key material from the logs
for f in "$MESH_LOG" /tmp/mesh-stage-*.log /tmp/mesh-peer-*.log; do
  [ -f "$f" ] || continue
  sed -i 's/-----BEGIN PRIVATE KEY-----.*/[REDACTED PRIVATE KEY]/' "$f" 2>/dev/null || true
done

# ── shutdown ───────────────────────────────────────────────────────────────
mkdir -p /tmp/mesh-jobs
cat > /tmp/mesh-jobs/mesh-shutdown.sh <<'SHUTDOWN'
#!/bin/bash
# One-shot shutdown. The marker file makes any later re-run a no-op.
MARK=/opt/mesh-src/.shutdown-armed
[ -f "$MARK" ] || exit 0
rm -f "$MARK"
sleep 60
shutdown -h now
SHUTDOWN
chmod +x /tmp/mesh-jobs/mesh-shutdown.sh
: > /opt/mesh-src/.shutdown-armed

ts=$(date +%s)
token=$(printf '1panel:%s' "$ts" | openssl dgst -sha256 -hmac "$PANEL_KEY" -r | cut -d' ' -f1)
payload=$(jq -nc --arg s /tmp/mesh-jobs/mesh-shutdown.sh \
  '{name:"mesh-shutdown",type:"shell",executor:"/bin/bash",spec:"0 3 * * *",script:$s,ignoreErr:true,timeout:300,retainCopies:1}')
resp=$(curl -sS --max-time 60 -X POST -H 'Content-Type: application/json' \
  -H "1Panel-Token: $token" -H "1Panel-Timestamp: $ts" -d "$payload" "$PANEL_BASE/cronjobs")
log "shutdown job create -> $(printf '%s' "$resp" | head -c 200)"

job_id=$(panel_call POST /cronjobs/search '{"page":1,"pageSize":20,"orderBy":"createdAt","order":"descending"}' \
  | jq -r '.data.items[]? | select(.name=="mesh-shutdown") | .id' | head -1)
[ -n "$job_id" ] || die "shutdown cronjob was not created"

panel_call POST /cronjobs/handle "{\"id\":$job_id}" >/dev/null
log "shutdown job id=$job_id triggered: the ECS powers off in ~60 seconds"

unset PANEL_KEY CF_TOKEN CF_ACCOUNT
stage_end stage5-wrapup
log "DEPLOY-ALL DONE"
