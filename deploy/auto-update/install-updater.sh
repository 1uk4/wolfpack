#!/usr/bin/env bash
# Keep the updater current: install-updater.sh <src-dir> <dest-dir> (root; deploy-release.sh calls it after a hubd/workerd deploy).
# Copies the release's updater files into <dest>.new, then swaps: the old set stays in <dest>.prev. Any missing file changes nothing.
set -euo pipefail
SRC=${1:?src dir}; DEST=${2:?dest dir}; RULES=${3:-/etc/polkit-1/rules.d/50-workerd-wolves.rules}
FILES=(auto-update.mjs release-components.json deploy-release.sh 50-workerd-wolves.rules)
for f in "${FILES[@]}"; do [ -f "$SRC/$f" ] || { echo "install-updater: $SRC/$f is missing; nothing changed" >&2; exit 1; }; done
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
# The polkit rule that lets the console start the update units: written only when it differs, atomically; a failure here never fails the update.
if ! cmp -s "$SRC/50-workerd-wolves.rules" "$RULES" 2>/dev/null; then
  if mkdir -p "$(dirname "$RULES")" 2>/dev/null && install -m 0644 "$SRC/50-workerd-wolves.rules" "$RULES.new" 2>/dev/null && mv -f "$RULES.new" "$RULES" 2>/dev/null; then
    echo "install-updater: $RULES updated"
  else
    echo "install-updater: could not install $RULES (the updater itself is installed)" >&2
  fi
fi
