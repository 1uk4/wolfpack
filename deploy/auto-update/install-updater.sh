#!/usr/bin/env bash
# Keep the updater current: install-updater.sh <src-dir> <dest-dir> [rules-target] (root; deploy-release.sh calls it after a hubd/workerd deploy).
# Copies the release's updater files into <dest>.new, then swaps: the old set stays in <dest>.prev. Any missing file changes nothing.
# Then, each step written only when it differs and never failing the update: the polkit rule, the four Update now / Retry units (with a
# daemon-reload when one changed), removal of the dead console-user rule, and the owner of the subscription directory.
# Host paths can be overridden (tests): WOLFPACK_UNIT_DIR, WOLFPACK_SYSTEMCTL, WOLFPACK_NODE, WOLFPACK_OLD_CONSOLE_RULE, WOLFPACK_SUBSCRIPTION_DIR.
set -euo pipefail
SRC=${1:?src dir}; DEST=${2:?dest dir}; RULES=${3:-/etc/polkit-1/rules.d/50-workerd-wolves.rules}
UNIT_DIR=${WOLFPACK_UNIT_DIR:-/etc/systemd/system}
SYSTEMCTL=${WOLFPACK_SYSTEMCTL:-systemctl}
OLD_CONSOLE_RULE=${WOLFPACK_OLD_CONSOLE_RULE:-/etc/polkit-1/rules.d/50-console-restart.rules}
SUB_DIR=${WOLFPACK_SUBSCRIPTION_DIR:-/var/lib/wolfpack-subscription}
FILES=(auto-update.mjs release-components.json deploy-release.sh 50-workerd-wolves.rules updater-lib.sh)
[ -f "$SRC/updater-lib.sh" ] || { echo "install-updater: $SRC/updater-lib.sh is missing; nothing changed" >&2; exit 1; }
# shellcheck source=updater-lib.sh
. "$SRC/updater-lib.sh"
for f in "${FILES[@]}" "${UPDATE_UNITS[@]}"; do [ -f "$SRC/$f" ] || { echo "install-updater: $SRC/$f is missing; nothing changed" >&2; exit 1; }; done
NEW="$DEST.new"
rm -rf "$NEW"
mkdir -p "$NEW"
for f in "${FILES[@]}"; do install -m 0644 "$SRC/$f" "$NEW/$f"; done
chmod 0755 "$NEW/deploy-release.sh"
if [ -d "$DEST" ]; then
  rm -rf "$DEST.prev"
  mv "$DEST" "$DEST.prev"
fi
mv "$NEW" "$DEST"
echo "install-updater: $DEST updated"
# The polkit rule that lets workerd-wolves start the update units: written only when it differs, atomically; a failure here never fails the update.
if ! cmp -s "$SRC/50-workerd-wolves.rules" "$RULES" 2>/dev/null; then
  if mkdir -p "$(dirname "$RULES")" 2>/dev/null && install -m 0644 "$SRC/50-workerd-wolves.rules" "$RULES.new" 2>/dev/null && mv -f "$RULES.new" "$RULES" 2>/dev/null; then
    echo "install-updater: $RULES updated"
  else
    echo "install-updater: could not install $RULES (the updater itself is installed)" >&2
  fi
fi
# The Update now / Retry units. Node: WOLFPACK_NODE, else the one the installed unit already runs (setup.sh picked it), else PATH.
node=${WOLFPACK_NODE:-}
if [ -z "$node" ]; then
  node=$(sed -n 's/^ExecStart=\([^ ]*\) .*/\1/p' "$UNIT_DIR/wolfpack-auto-update-now.service" 2>/dev/null | head -n1)
  [ -n "$node" ] && [ -x "$node" ] || node=$(command -v node || true)
fi
if [ -z "$node" ]; then
  echo "install-updater: no node found; update units not refreshed (the updater itself is installed)" >&2
else
  rc=0; out=$(install_update_units "$SRC" "$UNIT_DIR" "$node") || rc=$?
  case $rc in
    0) printf 'install-updater: update units written:\n%s\n' "$out"
       "$SYSTEMCTL" daemon-reload || echo "install-updater: systemctl daemon-reload failed" >&2 ;;
    1) ;;
    *) echo "install-updater: could not write the update units in $UNIT_DIR (the updater itself is installed)" >&2 ;;
  esac
fi
# The rule for the deleted `console` user (deploy/console/50-console-restart.rules, gone in F18) is dead: remove it.
if [ -e "$OLD_CONSOLE_RULE" ]; then
  if rm -f "$OLD_CONSOLE_RULE" 2>/dev/null; then echo "install-updater: removed $OLD_CONSOLE_RULE"; else echo "install-updater: could not remove $OLD_CONSOLE_RULE" >&2; fi
fi
prepare_subscription_dir "$SUB_DIR" || echo "install-updater: could not fix the owner of $SUB_DIR" >&2
