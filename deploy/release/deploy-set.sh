#!/usr/bin/env bash
# Deploy one release tag across the host's components in dependency order: hubd, then workerd and wolfd, then console (work-wolfpack-bw18V6v).
#   deploy-set.sh <X.Y.Z> [--wolf <name>]... [--skip <component>]... [--dry-run]
# Each step runs deploy-release.sh for that component (download, verify, install, its own health check and swap-back), then probes it again:
#   hubd = GET /healthz answers 200 on HUBD_HOST:HUBD_PORT (127.0.0.1 and /etc/wolfpack/hubd.env when unset); console = no service: GET / on the
#   same hub answers 200 with html (hubd serves the static export, HUBD_STATIC_DIR); others = systemctl is-active.
# A failed step swaps that component's `current` link back to `previous`, restarts its unit and STOPS: later components are never touched.
# Exit: 0 all deployed, 3 a step failed and was swapped back, 4 the swap-back failed or there was no previous release, otherwise the failing deploy-release.sh exit code. bash 3 compatible (macOS and Linux).
# Test seams (only with DEPLOY_TEST=1): DEPLOY_SET_INSTALLER, DEPLOY_OPT_ROOT, DEPLOY_SYSTEMCTL, DEPLOY_ENV_DIR.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
INSTALLER="$here/deploy-release.sh"; OPT_ROOT=/opt; SYSTEMCTL=systemctl; ENV_DIR=/etc/wolfpack
if [ "${DEPLOY_TEST:-}" = 1 ]; then
  INSTALLER="${DEPLOY_SET_INSTALLER:-$INSTALLER}"; OPT_ROOT="${DEPLOY_OPT_ROOT:-$OPT_ROOT}"; SYSTEMCTL="${DEPLOY_SYSTEMCTL:-$SYSTEMCTL}"; ENV_DIR="${DEPLOY_ENV_DIR:-$ENV_DIR}"
fi
log() { echo "deploy-set: $*"; }
VER="" DRY=0 WOLVES="" SKIP=" "
while [ $# -gt 0 ]; do
  case "$1" in
    --wolf) WOLVES="$WOLVES ${2:-}"; shift ;;
    --skip) SKIP="$SKIP${2:-} "; shift ;;
    --dry-run) DRY=1 ;;
    -*) echo "usage: deploy-set.sh <X.Y.Z> [--wolf <name>]... [--skip <component>]... [--dry-run]" >&2; exit 2 ;;
    *) VER=$1 ;;
  esac
  shift
done
[ -n "$VER" ] || { echo "usage: deploy-set.sh <X.Y.Z> [--wolf <name>]... [--skip <component>]... [--dry-run]" >&2; exit 2; }

hub_probe() { # [path [html]]: GET <path> on the hub (default /healthz) must answer 200; with html the body must be html
  local path=${1:-/healthz} html=${2:-} body; body=$(mktemp)
  local f="$ENV_DIR/hubd.env" h="${HUBD_HOST:-}" p="${HUBD_PORT:-}" code="" i=0
  [ -n "$h" ] || h=$(sed -n 's/^HUBD_HOST=//p' "$f" 2>/dev/null </dev/null | tail -n1)
  [ -n "$p" ] || p=$(sed -n 's/^HUBD_PORT=//p' "$f" 2>/dev/null </dev/null | tail -n1)
  [ -n "$h" ] || h=127.0.0.1
  [ "$h" != localhost ] || h=127.0.0.1
  case "$p" in ''|*[!0-9]*) log "hubd: no numeric HUBD_PORT; cannot probe /healthz"; return 1 ;; esac
  while [ $i -lt 5 ]; do
    code=$(curl --noproxy '*' -s -o "$body" -m 5 -w '%{http_code}' "http://$h:$p$path" </dev/null 2>/dev/null || true)
    if [ "$code" = 200 ] && { [ -z "$html" ] || grep -qi '<html' "$body" 2>/dev/null; }; then return 0; fi
    i=$((i + 1)); sleep "${DEPLOY_SET_RETRY_SLEEP:-1}"
  done
  [ "$code" = 503 ] && [ "$path" = / ] && log "hub answers 503 at /: is HUBD_STATIC_DIR set in the hubd unit?"
  log "hub $path on $h:$p answered '${code:-none}'${html:+ or not html} (expected 200${html:+ html})"; return 1
}

swap_back() { # <component>: current <- previous, restart the unit
  local o="$OPT_ROOT/wolfpack-$1" prev cur
  prev=$(readlink "$o/previous" 2>/dev/null) || { log "$1: no previous release to swap back to"; return 1; }
  cur=$(readlink "$o/current" 2>/dev/null || true)
  ln -sfn "$prev" "$o/current" || return 1
  [ -z "$cur" ] || ln -sfn "$cur" "$o/previous"
  [ "$1" = console ] && { log "console: swapped current back to $prev (static files, no service to restart)"; return 0; }
  "$SYSTEMCTL" restart "$1.service" </dev/null || { log "$1: restart after swap-back failed"; return 1; }
  log "$1: swapped current back to $prev and restarted"
}

step() { # <component> [wolf]
  local c=$1 w=${2:-} rc=0 ok=1
  case "$SKIP" in *" $c "*) log "$c: skipped"; return 0 ;; esac
  log "$c${w:+ ($w)} -> $VER"
  if [ $DRY = 1 ]; then return 0; fi
  if [ -n "$w" ]; then bash "$INSTALLER" "$c" "$VER" --wolf "$w" </dev/null || rc=$?
  else bash "$INSTALLER" "$c" "$VER" </dev/null || rc=$?; fi
  if [ $rc != 0 ]; then log "$c: deploy-release.sh exited $rc; stopping"; exit $rc; fi
  if [ "$c" = hubd ]; then hub_probe || ok=0
  elif [ "$c" = console ]; then hub_probe / html || ok=0
  elif [ -z "$w" ]; then "$SYSTEMCTL" is-active --quiet "$c.service" </dev/null || { log "$c.service is not active"; ok=0; }
  else "$SYSTEMCTL" is-active --quiet "wolfd@$w.service" </dev/null || { log "wolfd@$w.service is not active"; ok=0; }; fi
  if [ $ok = 0 ]; then
    if [ -z "$w" ]; then swap_back "$c" || exit 4; else log "wolfd@$w: deploy-release.sh already swapped back on failure; check the unit"; exit 4; fi
    log "stopping after $c"; exit 3
  fi
}

step hubd
step workerd
for w in $WOLVES; do step wolfd "$w"; done
step console
log "OK: $VER deployed in order hubd, workerd, wolfd, console"
