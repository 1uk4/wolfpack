#!/usr/bin/env bash
# Root-host setup for the one update path (work-wolfpack-KpWRQGm). Run as root ON the host, after the owner confirms each step.
#   setup.sh [--dry-run] install ( --bundle-file F --sha256 H | [--manifest-url URL] )
#       Takes the bundle TARBALL: from the channel manifest (default the stable manifest; the url and sha256 come from it) or a local file with an
#       explicit sha256. Verifies it, unpacks it into a root-only 0700 staging dir, and only then copies updater-root-core.mjs out (root, 0755).
#       Also lays out /opt/wolfpack (root-owned), seeds versions/<v> + the wolfpack link when there is none, installs wolfpack-update@.service and the
#       polkit rule (the existing rule is saved first). Nothing live restarts.
#   setup.sh [--dry-run] unit hubd|wolfd|workerd [--revert]
#       Saves the live unit under /opt/wolfpack/update/unit-backup/ and installs the bundle-path one (or puts the saved one back). Never restarts: you do.
#       update/cutover-complete is written when all three run the bundle path (it turns workerd's update.run onto the oneshot) and removed otherwise.
#   setup.sh dry-run-update     Runs the oneshot by hand with --dry-run: manifest, download, verify, unpack; no switch, no restart.
#   setup.sh [--dry-run] uninstall   Removes the oneshot, the polkit rule and the lock/marker files. unit-backup/ and versions/ stay.
# --dry-run prints every state-changing action ("DRY-RUN: ...") and changes nothing. SETUP_ROOT prefixes paths for tests (also skips the root check).
set -euo pipefail
umask 022
R="${SETUP_ROOT:-}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPT="$R"/opt/wolfpack
UPD=$OPT/update
UNITDIR="$R"/etc/systemd/system
POLKIT="$R"/etc/polkit-1/rules.d/50-workerd-wolves.rules
ENVF="$R"/etc/wolfpack/update.env
STABLE_MANIFEST="https://github.com/1uk4/wolfpack/releases/download/stable-manifest/stable.json"
DRY=0
OWN=()
[ -n "$R" ] || OWN=(-o root -g root)
die() { echo "setup.sh: $*" >&2; exit 1; }
log() { echo "==> $*"; }
run() { if ((DRY)); then printf 'DRY-RUN:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }
[ -n "$R" ] || [ "$(id -u)" = 0 ] || die "run as root"
sha_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

args=()
for a in "$@"; do if [ "$a" = --dry-run ] && [ "${1:-}" != dry-run-update ]; then DRY=1; else args+=("$a"); fi; done
set -- "${args[@]:-}"
CMD="${1:-}"
shift || true
reload() { [ -n "$R" ] || run systemctl daemon-reload; }
install_f() { run install ${OWN[@]+"${OWN[@]}"} "$@"; }

# cutover-complete exists only while hubd, wolfd@ and workerd-wolves all run the bundle-path unit files.
mark() {
  local f all=1
  for f in hubd.service wolfd@.service workerd-wolves.service; do cmp -s "$HERE/units/$f" "$UNITDIR/$f" 2>/dev/null || all=0; done
  if ((all)); then
    run touch "$UPD/cutover-complete"
    log "all three units run the bundle path: update.run now goes through the oneshot"
  else
    run rm -f "$UPD/cutover-complete"
  fi
}

case "$CMD" in
  install)
    FILE="" SHA="" MURL="$STABLE_MANIFEST"
    while (($#)); do case "$1" in
      --bundle-file) FILE=${2:-}; shift 2 ;;
      --sha256) SHA=${2:-}; shift 2 ;;
      --manifest-url) MURL=${2:-}; shift 2 ;;
      *) die "unknown option $1" ;; esac; done
    case "$MURL" in https://*|http://127.0.0.1[:/]*) ;; *) die "--manifest-url must be https or loopback" ;; esac
    # https only; plain http only for a manifest on this machine (127.0.0.1 or localhost), and then only for the bundle on the same host.
    PROTO='=https'
    case "$MURL" in http://127.0.0.1[:/]*|http://localhost[:/]*) PROTO='=https,http' ;; esac
    WORK=$(mktemp -d "${TMPDIR:-/tmp}/wolfpack-install.XXXXXX")
    chmod 700 "$WORK"
    trap 'rm -rf "$WORK"' EXIT
    if [ -z "$FILE" ]; then
      [ -z "$SHA" ] || die "--sha256 goes with --bundle-file; with a manifest the sha256 comes from it"
      log "reading the manifest $MURL"
      curl -fsSL --proto "$PROTO" --proto-redir "$PROTO" --max-time 30 -o "$WORK/manifest.json" "$MURL" || die "cannot fetch the manifest"
      read -r BURL SHA < <(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).bundle||{};if(!/^https:\/\/|^http:\/\/127\.0\.0\.1[:\/]/.test(b.url||"")||!/^[0-9a-f]{64}$/.test(b.sha256||""))process.exit(1);console.log(b.url,b.sha256)' "$WORK/manifest.json") || die "the manifest has no usable bundle entry, so there is nothing to install; try again after the release finishes, or use --bundle-file F --sha256 H"
      log "downloading $BURL"
      curl -fsSL --proto "$PROTO" --proto-redir "$PROTO" --max-time 900 -o "$WORK/bundle.tar.gz" "$BURL" || die "cannot download the bundle"
      FILE="$WORK/bundle.tar.gz"
    else
      [ -f "$FILE" ] || die "no such file: $FILE"
      [[ "${SHA:-}" =~ ^[0-9a-fA-F]{64}$ ]] || die "--bundle-file needs --sha256 <64 hex> (from the manifest, checked by you)"
      SHA=$(echo "$SHA" | tr 'A-F' 'a-f')
    fi
    GOT=$(sha_of "$FILE")
    [ "$GOT" = "$SHA" ] || die "sha256 mismatch: the bundle is $GOT, expected $SHA"
    log "sha256 verified; unpacking into a root-only staging dir"
    mkdir "$WORK/stage"
    chmod 700 "$WORK/stage"
    tar -xzf "$FILE" -C "$WORK/stage" --no-same-owner --no-same-permissions || die "cannot unpack the bundle"
    CORE=$(find "$WORK/stage" -maxdepth 3 -path '*/workerd/updater-root-core.mjs' -type f | head -1)
    [ -n "$CORE" ] || die "the bundle has no workerd/updater-root-core.mjs"
    log "layout $OPT (root-owned, 0755)"
    run install ${OWN[@]+"${OWN[@]}"} -d -m 0755 "$OPT" "$OPT/versions" "$UPD" "$UPD/unit-backup" "$UNITDIR"
    [ -n "$R" ] || run chown root:root "$OPT"
    install_f -m 0755 "$HERE/updater-root.mjs" "$UPD/updater-root.mjs"
    install_f -m 0755 "$CORE" "$UPD/core.mjs"
    install_f -m 0644 "$HERE/wolfpack-update@.service" "$UNITDIR/wolfpack-update@.service"
    run install ${OWN[@]+"${OWN[@]}"} -d -m 0755 "$(dirname "$POLKIT")"
    if [ -e "$POLKIT" ] && ! cmp -s "$HERE/../auto-update/50-workerd-wolves.rules" "$POLKIT"; then
      [ -e "$UPD/unit-backup/50-workerd-wolves.rules" ] || run cp -p "$POLKIT" "$UPD/unit-backup/50-workerd-wolves.rules" # the FIRST original is kept
    fi
    install_f -m 0644 "$HERE/../auto-update/50-workerd-wolves.rules" "$POLKIT"
    if [ ! -e "$ENVF" ]; then
      run install ${OWN[@]+"${OWN[@]}"} -d -m 0755 "$(dirname "$ENVF")"
      install_f -m 0600 "$HERE/update.env.example" "$ENVF"
    fi
    # the subscription dir the workerd user writes subscription.json in (same owner/group/mode as deploy/auto-update prepare_subscription_dir); an existing file is never overwritten
    SUBD="$R"/var/lib/wolfpack-subscription
    GRP=root
    [ -n "$R" ] || ! getent group workerd-wolves >/dev/null 2>&1 || GRP=workerd-wolves
    if [ ! -d "$SUBD" ]; then
      if [ -n "$R" ]; then run install -d -m 0775 "$SUBD"; else run install -d -m 0775 -o root -g "$GRP" "$SUBD"; fi
    fi
    reload
    if [ ! -e "$OPT/wolfpack" ]; then
      log "seeding the first version (no $OPT/wolfpack yet)"
      if ((DRY)); then
        echo "DRY-RUN: node $UPD/updater-root.mjs seed --file <the verified bundle> --sha256 $SHA"
      else
        cp "$FILE" "$UPD/seed.tar.gz"
        [ -z "$R" ] || export UPDATER_ROOT_ALLOW_NON_ROOT=1
        # the same lock the oneshot unit takes: no seed while an update runs, and the reverse
        flock -n -E 75 "$UPD/oneshot.lock" node "$UPD/updater-root.mjs" seed --file "$UPD/seed.tar.gz" --sha256 "$SHA"
        rm -f "$UPD/seed.tar.gz"
      fi
    else
      log "$OPT/wolfpack exists: not seeding"
    fi
    log "installed. Nothing live restarted: hubd, wolfd@* and workerd-wolves still run their old units." ;;
  unit)
    NAME=${1:-}
    REVERT=0
    [ "${2:-}" = --revert ] && REVERT=1
    case "$NAME" in hubd) F=hubd.service ;; workerd) F=workerd-wolves.service ;; wolfd) F=wolfd@.service ;; *) die "unit must be hubd, wolfd or workerd" ;; esac
    BK="$UPD/unit-backup/$F"
    if ((REVERT)); then
      [ -f "$BK" ] || die "no saved unit at $BK"
      install_f -m 0644 "$BK" "$UNITDIR/$F"
      log "put the saved $F back"
    else
      [ -f "$BK" ] || run cp -p "$UNITDIR/$F" "$BK" # the FIRST original is kept; a second run never overwrites it
      install_f -m 0644 "$HERE/units/$F" "$UNITDIR/$F"
      log "installed the bundle-path $F (the original is saved at $BK)"
    fi
    mark
    reload
    log "now restart it yourself (the runbook says when)" ;;
  dry-run-update)
    [ -f "$UPD/updater-root.mjs" ] || die "not installed: run setup.sh install first"
    exec bash -c "set -a; [ -f '$ENVF' ] && . '$ENVF'; set +a; export WORKERD_CONFIG_DIR=\${WORKERD_CONFIG_DIR:-/var/lib/workerd-wolves}; exec /usr/bin/flock -n -E 75 '$UPD/oneshot.lock' /usr/bin/node '$UPD/updater-root.mjs' run --dry-run" ;;
  uninstall)
    run rm -f "$UNITDIR/wolfpack-update@.service" "$POLKIT" "$UPD/updater-root.mjs" "$UPD/core.mjs" "$UPD/cutover-complete" "$UPD/oneshot.lock" "$UPD/lock" "$UPD/seed.tar.gz"
    reload
    log "removed the oneshot, the polkit rule and the markers; $UPD/unit-backup (the saved units and the original polkit rule) and versions/ stay" ;;
  *) sed -n 2,13p "${BASH_SOURCE[0]}"; exit 64 ;;
esac
