#!/usr/bin/env bash
# Build ONE component's linux-x64 release asset, version-stamped. Runs at release time only (release.yml) or by hand.
#   scripts/release-build.sh <component> <version X.Y.Z> <out-dir>
# Writes <out>/<asset> and <out>/<asset>.sha256 (sha256sum format). VERSION inside the artifact: scripts/release-version.mjs --release,
# so "<version>" when HEAD is the <component>/v<version> tag (release.yml) and "<version>+<short sha>" for a by-hand build off the tag.
# Asset names come from scripts/release-components.json. 
set -euo pipefail
COMP=${1:?component}; VER=${2:?version}; OUT=${3:?out dir}
cd "$(dirname "$0")/.."
[[ "$VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-main\.[1-9][0-9]*)?$ ]] || { echo "version must be X.Y.Z or X.Y.Z-main.N, got $VER" >&2; exit 2; }
ASSET=$(node -e 'const c=require("./scripts/release-components.json")[process.argv[1]];if(!c){console.error("unknown component "+process.argv[1]);process.exit(2)};console.log(c.asset.replace("{version}",process.argv[2]))' "$COMP" "$VER")
STAMP=$(node scripts/release-version.mjs "$COMP" --release "$VER")
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
case "$COMP" in
  wolfd)
    scripts/build-wolfd-release.sh --arch x64 --version "$VER" --out "$OUT"
    ;;
  workerd|hubd)
    npx tsc --build
    STAGE=$(mktemp -d)
    node "deploy/$COMP/build-bundle.mjs" "$STAGE/$COMP"
    cp "deploy/$COMP"/{setup.sh,"$COMP.service","$COMP.env.example"} "$STAGE/$COMP/"
    if [ "$COMP" = hubd ] || [ "$COMP" = workerd ]; then # the updater files deploy-release.sh installs into /opt/wolfpack-auto-update
      mkdir -p "$STAGE/$COMP/updater"
      cp scripts/auto-update.mjs scripts/release-components.json deploy/release/deploy-release.sh deploy/auto-update/50-workerd-wolves.rules deploy/auto-update/install-updater.sh deploy/auto-update/updater-lib.sh deploy/auto-update/wolfpack-auto-update-{now,retry}{,@}.service "$STAGE/$COMP/updater/"
    fi
    printf '%s\n' "$STAMP" > "$STAGE/$COMP/VERSION"
    tar -czf "$OUT/$ASSET" -C "$STAGE" "$COMP"
    rm -rf "$STAGE"
    ;;
  console)
    # The static export (apps/console/static-shell/out, `pnpm --filter @wolfpack/console build:static`), served by hubd (HUBD_STATIC_DIR).
    # Platform neutral files, so any OS can build it. Bundle: console/{setup.sh,deploy-release.sh,RUNBOOK.md,VERSION,app/<export>}. No console service.
    npx tsc --build
    pnpm --filter @wolfpack/console build:static
    [ -f apps/console/static-shell/out/index.html ] || { echo "static export has no index.html" >&2; exit 1; }
    STAGE=$(mktemp -d)
    mkdir -p "$STAGE/console/app"
    cp -a apps/console/static-shell/out/. "$STAGE/console/app/"
    cp deploy/console/{setup.sh,RUNBOOK.md} deploy/release/deploy-release.sh "$STAGE/console/"
    printf '%s\n' "$STAMP" > "$STAGE/console/VERSION"
    cp "$STAGE/console/VERSION" "$STAGE/console/app/VERSION"
    scripts/smoke-console-release.sh "$STAGE/console/app"
    tar -czf "$OUT/$ASSET" -C "$STAGE" console
    rm -rf "$STAGE"
    ;;
  *) echo "no build recipe for $COMP" >&2; exit 2;;
esac
[ -f "$OUT/$ASSET" ] || { echo "expected $OUT/$ASSET was not produced" >&2; exit 1; }
node scripts/release-guard.mjs "$OUT/$ASSET"
(cd "$OUT" && { sha256sum "$ASSET" 2>/dev/null || shasum -a 256 "$ASSET"; } > "$ASSET.sha256")
echo "built $OUT/$ASSET ($STAMP)"; cat "$OUT/$ASSET.sha256"
