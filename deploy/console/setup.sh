#!/usr/bin/env bash
# Install the static console (work-wolfpack-HGo7YBr). There is NO console service: hubd serves the export at / (HUBD_STATIC_DIR).
# Installing = unpack the bundle's app/ (the Next static export: index.html, _next/...) into a new release dir and flip `current`.
#   setup.sh [--dry-run] setup
#   setup.sh [--dry-run] install --bundle <dir with app/index.html, VERSION>
#   setup.sh [--dry-run] rollback
#   setup.sh [--dry-run] uninstall
# Run as root ON the host. hubd reads <OPT>/current at each request, so a flip needs no restart.
set -euo pipefail
# SETUP_ROOT: path prefix for the install tree, so tests can drive `install` in a temp dir (also skips the root check).
R="${SETUP_ROOT:-}"
DRY=0 CMD="" BUNDLE=""
OPT="$R"/opt/wolfpack-console
KEEP_RELEASES=5
die() { echo "setup.sh: $*" >&2; exit 1; }
log() { echo "==> $*"; }
run() { if ((DRY)); then printf 'DRY-RUN:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }
while (($#)); do
  case "$1" in
    --dry-run) DRY=1 ;;
    --bundle) BUNDLE="${2:?--bundle needs a dir}"; shift ;;
    setup | install | rollback | uninstall) CMD="$1" ;;
    *) die "unknown argument $1" ;;
  esac
  shift
done
[[ -n $CMD ]] || die "usage: setup.sh [--dry-run] setup|install|rollback|uninstall [--bundle <dir>]"
((DRY)) || [[ -n $R || $EUID -eq 0 ]] || die "run as root (or use --dry-run)"

cmd_setup() {
  log "directories"
  run install -d -m 0755 "$OPT" "$OPT/releases"
  echo "setup done. Next: 'setup.sh install --bundle <dir>', then set HUBD_STATIC_DIR=/opt/wolfpack-console/current for hubd (deploy/hubd/RUNBOOK.md)."
}

cmd_install() {
  [[ -n $BUNDLE ]] || die "install needs --bundle <dir>"
  [[ -f $BUNDLE/app/index.html ]] || die "$BUNDLE/app/index.html not found (the static export)"
  local ver rel old cur prev
  ver="$(cat "$BUNDLE/VERSION" 2>/dev/null || echo unknown)"
  rel="$OPT/releases/$(date -u +%Y%m%dT%H%M%SZ)-$ver"
  log "new release $rel (current stays live until the symlink flips)"
  if ((DRY)); then
    echo "DRY-RUN: copy $BUNDLE/app + VERSION into $rel; flip $OPT/current -> $rel (old current -> $OPT/previous); prune to $KEEP_RELEASES releases; no service is touched"
    return
  fi
  install -d -m 0755 "$OPT/releases" "$rel"
  cp -a "$BUNDLE/app/." "$rel/"
  install -m 0644 "$BUNDLE/VERSION" "$rel/VERSION"
  if [[ -f $BUNDLE/RUNBOOK.md ]]; then install -m 0644 "$BUNDLE/RUNBOOK.md" "$rel/RUNBOOK.md"; fi
  chown -R root:root "$rel" 2>/dev/null || true
  chmod -R go-w "$rel"
  if [[ -n "$(find "$rel" \( -name 'auth.json' -o -name '.env' -o -name '.env.*' \) -print -quit)" ]]; then
    rm -rf "$rel"; die "bundle holds an env/auth file; nothing changed"
  fi
  if [[ -L $OPT/current ]]; then ln -sfn "$(readlink -f "$OPT/current")" "$OPT/previous.new" && mv -T "$OPT/previous.new" "$OPT/previous"; fi
  ln -sfn "$rel" "$OPT/current.new" && mv -T "$OPT/current.new" "$OPT/current" # rename(2): atomic
  install -m 0755 "$(dirname "${BASH_SOURCE[0]}")/setup.sh" "$OPT/setup.sh" 2>/dev/null || true
  cur="$(readlink -f "$OPT/current")"; prev="$(readlink -f "$OPT/previous" 2>/dev/null || true)"
  # shellcheck disable=SC2012
  ls -1dt "$OPT"/releases/* | tail -n +"$((KEEP_RELEASES + 1))" | while read -r old; do [[ $old == "$cur" || $old == "$prev" ]] || rm -rf "$old"; done
  echo "installed $ver"
}

cmd_rollback() {
  if ((DRY)); then echo "DRY-RUN: swap $OPT/current and $OPT/previous (needs $OPT/previous to exist)"; [[ -L $OPT/previous ]] || echo "WOULD FAIL: no $OPT/previous"; return; fi
  [[ -L $OPT/previous ]] || die "no $OPT/previous to roll back to"
  local cur prev
  cur="$(readlink -f "$OPT/current")"; prev="$(readlink -f "$OPT/previous")"
  [[ -f $prev/index.html ]] || die "$prev has no index.html"
  ln -sfn "$prev" "$OPT/current.new" && mv -T "$OPT/current.new" "$OPT/current"
  ln -sfn "$cur" "$OPT/previous.new" && mv -T "$OPT/previous.new" "$OPT/previous"
  echo "rolled back to $(cat "$prev/VERSION" 2>/dev/null || echo "$prev")"
}

cmd_uninstall() {
  log "uninstall console (static files only; unset HUBD_STATIC_DIR for hubd first, or hubd will not start)"
  run rm -rf "$OPT"
}

"cmd_$CMD"
