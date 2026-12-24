#!/usr/bin/env bash
# Root-host setup for the one update path (work-wolfpack-KpWRQGm). Run as root ON the host, after the owner confirms each step.
#   setup.sh [--dry-run] install --bundle <unpacked bundle dir (has workerd/updater-root-core.mjs)>
#       /opt/wolfpack/{versions,update}, the oneshot entry + core, wolfpack-update@.service, the polkit rule, /etc/wolfpack/update.env. Nothing live changes.
#   setup.sh [--dry-run] unit hubd|wolfd|workerd [--revert]
#       Saves the live unit under /opt/wolfpack/update/unit-backup/ and installs the bundle-path one (or puts the saved one back). Never restarts: you do.
#   setup.sh dry-run-update
#       Runs the oneshot by hand with --dry-run: manifest, download, verify, unpack; no switch, no restart.
#   setup.sh [--dry-run] uninstall
#       Removes the oneshot, the polkit rule and /opt/wolfpack/update (versions and units stay).
# --dry-run prints every state-changing action ("DRY-RUN: ...") and changes nothing. SETUP_ROOT prefixes paths for tests (also skips the root check).
set -euo pipefail
R="${SETUP_ROOT:-}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPT="$R"/opt/wolfpack
UPD=$OPT/update
UNITDIR="$R"/etc/systemd/system
POLKIT="$R"/etc/polkit-1/rules.d/50-workerd-wolves.rules
ENVF="$R"/etc/wolfpack/update.env
DRY=0
die() { echo "setup.sh: $*" >&2; exit 1; }
log() { echo "==> $*"; }
run() { if ((DRY)); then printf 'DRY-RUN:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }
[ -n "$R" ] || [ "$(id -u)" = 0 ] || die "run as root"

args=()
for a in "$@"; do if [ "$a" = --dry-run ] && [ "${1:-}" != dry-run-update ]; then DRY=1; else args+=("$a"); fi; done
set -- "${args[@]:-}"
CMD="${1:-}"
shift || true

reload() { [ -n "$R" ] || run systemctl daemon-reload; }

case "$CMD" in
  install)
    BUNDLE=""
    while (($#)); do case "$1" in --bundle) BUNDLE=${2:-}; shift 2 ;; *) die "unknown option $1" ;; esac; done
    [ -f "$BUNDLE/workerd/updater-root-core.mjs" ] || die "--bundle <dir> must contain workerd/updater-root-core.mjs"
    log "layout $OPT (root-owned, 0755)"
    run install -d -m 0755 "$OPT" "$OPT/versions" "$UPD" "$UPD/unit-backup" "$UNITDIR"
    run install -m 0644 "$HERE/updater-root.mjs" "$UPD/updater-root.mjs"
    run install -m 0644 "$BUNDLE/workerd/updater-root-core.mjs" "$UPD/core.mjs"
    run install -m 0644 "$HERE/wolfpack-update@.service" "$UNITDIR/wolfpack-update@.service"
    run install -d -m 0755 "$(dirname "$POLKIT")"
    run install -m 0644 "$HERE/../auto-update/50-workerd-wolves.rules" "$POLKIT"
    if [ ! -e "$ENVF" ]; then
      run install -d -m 0755 "$(dirname "$ENVF")"
      run install -m 0600 "$HERE/update.env.example" "$ENVF"
    fi
    reload
    log "installed. Nothing live changed: hubd, wolfd@* and workerd-wolves still run their old units." ;;
  unit)
    NAME=${1:-}
    REVERT=0
    [ "${2:-}" = --revert ] && REVERT=1
    case "$NAME" in hubd) F=hubd.service ;; workerd) F=workerd-wolves.service ;; wolfd) F=wolfd@.service ;; *) die "unit must be hubd, wolfd or workerd" ;; esac
    BK="$UPD/unit-backup/$F"
    if ((REVERT)); then
      [ -f "$BK" ] || die "no saved unit at $BK"
      run install -m 0644 "$BK" "$UNITDIR/$F"
      log "put the saved $F back"
    else
      [ -f "$BK" ] || run cp -p "$UNITDIR/$F" "$BK" # the FIRST original is kept; a second run never overwrites it
      run install -m 0644 "$HERE/units/$F" "$UNITDIR/$F"
      log "installed the bundle-path $F (the original is saved at $BK)"
    fi
    reload
    log "now restart it yourself (the runbook says when)" ;;
  dry-run-update)
    [ -f "$UPD/updater-root.mjs" ] || die "not installed: run setup.sh install first"
    exec bash -c "set -a; [ -f '$ENVF' ] && . '$ENVF'; set +a; exec /usr/bin/node '$UPD/updater-root.mjs' run --dry-run" ;;
  uninstall)
    run rm -f "$UNITDIR/wolfpack-update@.service" "$POLKIT"
    run rm -rf "$UPD"
    reload
    log "removed the oneshot, the polkit rule and $UPD" ;;
  *) sed -n 2,13p "${BASH_SOURCE[0]}"; exit 64 ;;
esac
