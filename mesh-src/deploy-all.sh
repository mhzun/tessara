#!/usr/bin/env bash
# mesh deploy-all — idempotent one-shot pipeline, from preflight to power off.
#
#   ./deploy-all.sh            run every stage in order
#   ./deploy-all.sh stage3     run a single stage (stage1..stage5)
#
# Credentials are read from the environment (PANEL_KEY, CF_TOKEN, CF_ACCOUNT) and are
# never written to the repository.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/scripts/lib.sh"

STAGE="${1:-all}"

run_stage() {  # run_stage <script> <label>
  local script="$1" label="$2" rc=0
  log "### $label ($script)"
  bash "$HERE/scripts/$script" || rc=$?
  if [ "$rc" != "0" ]; then
    log "### $label failed with rc=$rc"
    return "$rc"
  fi
  log "### $label ok"
  return 0
}

rollback() {
  log "### rolling back after $1"
  bash "$HERE/scripts/rollback.sh" || true
  exit 1
}

case "$STAGE" in
  all)
    run_stage stage1.sh stage1-preflight || rollback stage1
    run_stage stage2.sh stage2-cloudflare || rollback stage2
    run_stage stage3.sh stage3-server || rollback stage3
    run_stage stage4-acceptance.sh stage4-acceptance || rollback stage4
    run_stage stage5-wrapup.sh stage5-wrapup || rollback stage5
    ;;
  stage1) run_stage stage1.sh stage1-preflight || exit 1 ;;
  stage2) run_stage stage2.sh stage2-cloudflare || exit 1 ;;
  stage3) run_stage stage3.sh stage3-server || exit 1 ;;
  stage4) run_stage stage4-acceptance.sh stage4-acceptance || exit 1 ;;
  stage5) run_stage stage5-wrapup.sh stage5-wrapup || exit 1 ;;
  *)
    echo "usage: $0 [all|stage1|stage2|stage3|stage4|stage5]" >&2
    exit 2
    ;;
esac

log "DEPLOY-ALL DONE ($STAGE)"
