/**
 * The worker-machine installer served by GET /v1/install (public, like the pairing page; work-wolfpack-wUaTZft). `machine add` prints the one line that fetches it:
 *   curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <pairing code>
 * The script names no host: the hub URL and the code come from its arguments. It needs no root, git, pnpm or build:
 * it downloads the prebuilt wolfpack bundle (scripts/build-install-bundle.mjs, a GitHub release asset), fetches Node into the user's
 * data dir when the machine has none (>= 22.18), puts `wolfpack` in ~/.local/bin and runs `wolfpack join <hub> --code <code>`.
 * POSIX sh, so it runs on Linux and macOS. Overrides for testing: --bundle-url, --bundle-file, --no-join, WOLFPACK_HOME.
 * Do not use a shell `${` in the text below: this is a template literal (write `$name`).
 */
export const BUNDLE_REPO_URL = "https://github.com/1uk4/wolfpack/releases/download";

export const INSTALL_SCRIPT = `#!/bin/sh
# Wolfpack worker installer: installs the wolfpack bundle for this user and joins this machine to a hub.
set -eu
USAGE="usage: curl -fsSL <hub>/v1/install | sh -s -- --hub <hub-url> --code <pairing-code> [--channel stable|main] [--bundle-url URL | --bundle-file PATH]"
NODE_VERSION="22.21.1"
REPO_URL="${BUNDLE_REPO_URL}"
hub=""; code=""; channel=""; bundle_url=""; bundle_file=""; join=1
while [ $# -gt 0 ]; do
  case "$1" in
    --no-join) join=0; shift ;;
    --hub|--code|--channel|--bundle-url|--bundle-file)
      if [ $# -lt 2 ]; then echo "$1 needs a value" >&2; echo "$USAGE" >&2; exit 2; fi
      case "$1" in
        --hub) hub="$2" ;; --code) code="$2" ;; --channel) channel="$2" ;;
        --bundle-url) bundle_url="$2" ;; --bundle-file) bundle_file="$2" ;;
      esac
      shift 2 ;;
    *) echo "unknown argument: $1" >&2; echo "$USAGE" >&2; exit 2 ;;
  esac
done
if [ "$join" = 1 ] && { [ -z "$hub" ] || [ -z "$code" ]; }; then echo "$USAGE" >&2; exit 2; fi
case "$channel" in ""|stable|main) ;; *) echo "--channel must be stable or main" >&2; exit 2 ;; esac
[ -n "\${HOME:-}" ] || { echo "HOME is not set" >&2; exit 1; }

say() { echo "wolfpack install: $*"; }
die() { echo "wolfpack install: $*" >&2; exit 1; }
if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -q -O "$2" "$1"; }
else
  die "curl or wget is required"
fi
command -v tar >/dev/null 2>&1 || die "tar is required"

case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) die "unsupported OS $(uname -s) (Linux and macOS only)" ;; esac
case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) die "unsupported CPU $(uname -m)" ;; esac

base="\${WOLFPACK_HOME:-$HOME/.local/share/wolfpack}"
bindir="$HOME/.local/bin"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM
mkdir -p "$base" "$bindir"

# 1. Node >= 22.18: the one on PATH if it is new enough, else the official tarball into $base/node.
node_ok() { command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null; }
if node_ok; then
  say "using node $(node -v) from PATH"
else
  nodepkg="node-v$NODE_VERSION-$os-$arch"
  say "fetching node v$NODE_VERSION ($os-$arch) from nodejs.org"
  fetch "https://nodejs.org/dist/v$NODE_VERSION/$nodepkg.tar.gz" "$tmp/node.tar.gz" || die "could not download node (is nodejs.org reachable?)"
  if fetch "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" "$tmp/shasums" 2>/dev/null; then
    want="$(grep " $nodepkg.tar.gz\$" "$tmp/shasums" | cut -d' ' -f1)"
    if command -v sha256sum >/dev/null 2>&1; then got="$(sha256sum "$tmp/node.tar.gz" | cut -d' ' -f1)"
    elif command -v shasum >/dev/null 2>&1; then got="$(shasum -a 256 "$tmp/node.tar.gz" | cut -d' ' -f1)"
    else got="$want"; fi
    [ -n "$want" ] && [ "$want" = "$got" ] || die "node download checksum mismatch"
  fi
  mkdir "$tmp/nodex"
  tar -xzf "$tmp/node.tar.gz" -C "$tmp/nodex"
  rm -rf "$base/node"
  mv "$tmp/nodex/$nodepkg" "$base/node"
fi

# 2. The bundle: --bundle-file, --bundle-url, else the latest release asset (channel stable, falling back to main).
if [ -n "$bundle_file" ]; then
  [ -f "$bundle_file" ] || die "no such bundle file: $bundle_file"
  cp "$bundle_file" "$tmp/bundle.tar.gz"
else
  if [ -n "$bundle_url" ]; then urls="$bundle_url"
  elif [ -n "$channel" ]; then urls="$REPO_URL/install-bundle-$channel/wolfpack-bundle.tar.gz"
  else urls="$REPO_URL/install-bundle-stable/wolfpack-bundle.tar.gz $REPO_URL/install-bundle-main/wolfpack-bundle.tar.gz"; fi
  got=0
  for u in $urls; do
    say "downloading $u"
    if fetch "$u" "$tmp/bundle.tar.gz" 2>/dev/null; then got=1; break; fi
  done
  [ "$got" = 1 ] || die "could not download the wolfpack bundle (no release has published one yet?); pass --bundle-url or --bundle-file"
fi
mkdir "$tmp/bx"
tar -xzf "$tmp/bundle.tar.gz" -C "$tmp/bx"
[ -f "$tmp/bx/wolfpack/wolfpack.mjs" ] || die "the bundle is not a wolfpack bundle"
rm -rf "$base/wolfpack"
mv "$tmp/bx/wolfpack" "$base/wolfpack"
printf '#!/bin/sh\\nexec "%s" "$@"\\n' "$base/wolfpack/bin/wolfpack" > "$bindir/wolfpack"
chmod 755 "$bindir/wolfpack"
say "installed wolfpack $(cat "$base/wolfpack/VERSION") in $base/wolfpack ($bindir/wolfpack)"
case ":$PATH:" in *":$bindir:"*) ;; *) say "note: add $bindir to your PATH (for example: export PATH=\\"$bindir:\\$PATH\\")" ;; esac

[ "$join" = 1 ] || exit 0
# The code is visible in the process list (ps) while join runs; it is single-use and short-lived (10 minutes).
exec "$bindir/wolfpack" join "$hub" --code "$code"
`;
