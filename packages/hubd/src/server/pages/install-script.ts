/**
 * The worker-machine installer served by GET /v1/install (public, like the pairing page; work-wolfpack-wUaTZft). `machine add` prints the one line that fetches it:
 *   curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <pairing code>
 * The script names no host: the hub URL and the code come from its arguments. It needs no root, git, pnpm or build:
 * it downloads the prebuilt wolfpack bundle (scripts/install/build-install-bundle.mjs, a GitHub release asset, with its .sha256), fetches Node into the
 * user's data dir when the machine has none (>= 22.18), puts `wolfpack` in ~/.local/bin and runs `wolfpack join <hub> --code <code>`.
 * POSIX sh, so it runs on Linux and macOS. Overrides: --bundle-url, --bundle-file (+ --bundle-sha256), --no-join, WOLFPACK_HOME,
 * WOLFPACK_NODE_DIST (a mirror of nodejs.org/dist; the Node sha256 stays pinned in the script).
 * The whole script is one main() called on the last line, so a truncated download runs nothing. Node and the bundle are checksum-verified
 * and there is no skip path (only a local --bundle-file may omit its sha256, and says so).
 * Do not use a shell brace-dollar in the text below: this is a template literal (write `$name`, and double every backslash).
 */
const BUNDLE_REPO_URL = "https://github.com/1uk4/wolfpack/releases/download";

export function installScript(channel: "stable" | "main" | undefined): string {
  return channel === "main" ? INSTALL_SCRIPT.replace('hub_channel=""', 'hub_channel="main"') : INSTALL_SCRIPT;
}

export const INSTALL_SCRIPT = `#!/bin/sh
# Wolfpack worker installer: installs the wolfpack bundle for this user and joins this machine to a hub.
# Everything runs inside main(), called on the last line: a truncated download defines functions and runs nothing.
set -eu
USAGE="usage: curl -fsSL <hub>/v1/install | sh -s -- --hub <hub-url> --code <pairing-code> [--channel stable|main] [--bundle-url URL [--bundle-sha256 HEX] | --bundle-file PATH [--bundle-sha256 HEX]]"
NODE_VERSION="22.21.1"
# Pinned sha256 of the official node-v22.21.1 tarballs (nodejs.org SHASUMS256.txt). Update together with NODE_VERSION.
SHA_NODE_LINUX_X64="219a152ea859861d75adea578bdec3dce8143853c13c5187f40c40e77b0143b2"
SHA_NODE_LINUX_ARM64="c86830dedf77f8941faa6c5a9c863bdfdd1927a336a46943decc06a38f80bfb2"
SHA_NODE_DARWIN_X64="8e3dc89614debe66c2a6ad2313a1adb06eb37db6cd6c40d7de6f7d987f7d1afd"
SHA_NODE_DARWIN_ARM64="c170d6554fba83d41d25a76cdbad85487c077e51fa73519e41ac885aa429d8af"
REPO_URL="${BUNDLE_REPO_URL}"

say() { echo "wolfpack install: $*"; }
die() { echo "wolfpack install: $*" >&2; exit 1; }

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else die "sha256sum or shasum is required to verify downloads"; fi
}
# check_sha FILE WANT WHAT: dies unless the sha256 of FILE is WANT.
check_sha() {
  [ -n "$2" ] || die "no checksum for $3"
  have="$(sha256_of "$1")"
  [ "$have" = "$2" ] || die "$3 checksum mismatch (want $2, got $have); not installing"
}
# swap_in SRC DST: DST is replaced by SRC (same filesystem); the old one is moved aside first and removed last.
swap_in() {
  rm -rf "$2.old"
  if [ -e "$2" ]; then mv "$2" "$2.old"; fi
  mv "$1" "$2"
  rm -rf "$2.old"
}

main() {
  hub_channel=""
  hub=""; code=""; channel=""; bundle_url=""; bundle_file=""; bundle_sha=""; join=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --no-join) join=0; shift ;;
      --hub|--code|--channel|--bundle-url|--bundle-file|--bundle-sha256)
        if [ $# -lt 2 ]; then echo "$1 needs a value" >&2; echo "$USAGE" >&2; exit 2; fi
        case "$1" in
          --hub) hub="$2" ;; --code) code="$2" ;; --channel) channel="$2" ;;
          --bundle-url) bundle_url="$2" ;; --bundle-file) bundle_file="$2" ;; --bundle-sha256) bundle_sha="$2" ;;
        esac
        shift 2 ;;
      *) echo "unknown argument: $1" >&2; echo "$USAGE" >&2; exit 2 ;;
    esac
  done
  if [ "$join" = 1 ] && { [ -z "$hub" ] || [ -z "$code" ]; }; then echo "$USAGE" >&2; exit 2; fi
  case "$channel" in ""|stable|main) ;; *) echo "--channel must be stable or main" >&2; exit 2 ;; esac
  [ -n "${"${HOME:-}"}" ] || { echo "HOME is not set" >&2; exit 1; }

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

  base="${"${WOLFPACK_HOME:-$HOME/.local/share/wolfpack}"}"
  bindir="$HOME/.local/bin"
  mkdir -p "$base" "$bindir"
  pick="$channel"
  state="$base/release-channel.json"; other="${"${WOLFPACK_HOME:-$HOME/.wolfpack}"}/release-channel.json"
  if [ "$os" = darwin ]; then t="$state"; state="$other"; other="$t"; fi
  if [ -z "$pick" ]; then
    saved="$state"
    [ -f "$saved" ] || saved="$other"
    if [ -f "$saved" ]; then
      pick=stable
      if grep -Eq '"channel"[[:space:]]*:[[:space:]]*"main"' "$saved"; then pick=main; fi
    else
      channel="$hub_channel"; pick="$hub_channel"
    fi
  fi
  # $state is the file this machine's updater reads. --channel or a main hub writes it atomically, keeping its valid mode, runtime and
  # component modes; with neither, an existing file is left alone.
  if [ -n "$channel" ]; then
    mode=button; extra=""
    if [ -f "$state" ]; then
      json="$(tr '\\n' ' ' < "$state")"
      old="$(printf '%s' "$json" | sed -nE 's/.*"mode"[[:space:]]*:[[:space:]]*"(off|button|auto)".*/\\1/p')"
      [ -n "$old" ] && mode="$old"
      old="$(printf '%s' "$json" | sed -nE 's/.*"runtime"[[:space:]]*:[[:space:]]*"(source|bundle)".*/\\1/p')"
      [ -n "$old" ] && extra=",\\"runtime\\":\\"$old\\""
      old="$(printf '%s' "$json" | sed -nE 's/.*"components"[[:space:]]*:[[:space:]]*(\\{([[:space:]]*"(console|hubd|wolfd|workerd)"[[:space:]]*:[[:space:]]*"(off|button|auto)"[[:space:]]*,?)*[[:space:]]*\\}).*/\\1/p')"
      [ -n "$old" ] && extra="$extra,\\"components\\":$old"
    fi
    mkdir -p "${"${state%/*}"}"
    printf '{"schema":1,"channel":"%s","mode":"%s"%s}\\n' "$channel" "$mode" "$extra" > "$state.tmp"
    mv "$state.tmp" "$state"
  fi
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' INT TERM HUP

  # 1. Node >= 22.18: the one on PATH if it is new enough, else the official tarball (pinned sha256) into $base/node.
  if command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null; then
    say "using node $(node -v) from PATH"
  else
    nodepkg="node-v$NODE_VERSION-$os-$arch"
    case "$os-$arch" in
      linux-x64) want="$SHA_NODE_LINUX_X64" ;; linux-arm64) want="$SHA_NODE_LINUX_ARM64" ;;
      darwin-x64) want="$SHA_NODE_DARWIN_X64" ;; darwin-arm64) want="$SHA_NODE_DARWIN_ARM64" ;;
    esac
    dist="${"${WOLFPACK_NODE_DIST:-https://nodejs.org/dist}"}"
    say "fetching node v$NODE_VERSION ($os-$arch) from $dist"
    fetch "$dist/v$NODE_VERSION/$nodepkg.tar.gz" "$tmp/node.tar.gz" || die "could not download node (is $dist reachable?)"
    check_sha "$tmp/node.tar.gz" "$want" "node download"
    mkdir "$tmp/nodex"
    tar -xzf "$tmp/node.tar.gz" -C "$tmp/nodex"
    [ -x "$tmp/nodex/$nodepkg/bin/node" ] || die "the node download has no bin/node"
    rm -rf "$base/node.new"
    mv "$tmp/nodex/$nodepkg" "$base/node.new"
    swap_in "$base/node.new" "$base/node"
  fi

  # 2. The bundle and its .sha256: --bundle-file, --bundle-url, else the chosen channel's asset (none chosen: stable, then main).
  if [ -n "$bundle_file" ]; then
    [ -f "$bundle_file" ] || die "no such bundle file: $bundle_file"
    cp "$bundle_file" "$tmp/bundle.tar.gz"
    if [ -n "$bundle_sha" ]; then check_sha "$tmp/bundle.tar.gz" "$bundle_sha" "bundle file"
    else say "note: --bundle-file without --bundle-sha256: this local file is NOT checksum-verified"; fi
  else
    if [ -n "$bundle_url" ]; then
      case "$bundle_url" in *\\?*) [ -n "$bundle_sha" ] || die "a --bundle-url with a query string needs --bundle-sha256 (there is no <url>.sha256 to derive)" ;; esac
      urls="$bundle_url"
    elif [ -n "$pick" ]; then urls="$REPO_URL/install-bundle-$pick/wolfpack-bundle.tar.gz"
    else urls="$REPO_URL/install-bundle-stable/wolfpack-bundle.tar.gz $REPO_URL/install-bundle-main/wolfpack-bundle.tar.gz"; fi
    got=0; : > "$tmp/err"
    for u in $urls; do
      say "downloading $u"
      if fetch "$u" "$tmp/bundle.tar.gz" 2>>"$tmp/err"; then got=1; break; fi
    done
    if [ "$got" != 1 ]; then cat "$tmp/err" >&2; die "could not download the wolfpack bundle (no release has published one yet?); pass --bundle-url or --bundle-file"; fi
    if [ -z "$bundle_sha" ]; then
      fetch "$u.sha256" "$tmp/bundle.sha256" 2>"$tmp/err" || { cat "$tmp/err" >&2; die "could not download $u.sha256; refusing an unverified bundle"; }
      bundle_sha="$(cut -d' ' -f1 "$tmp/bundle.sha256" | head -n 1)"
    fi
    check_sha "$tmp/bundle.tar.gz" "$bundle_sha" "bundle"
  fi
  # Update contract (docs/design/one-update-path.md): $base/versions/<v>/ + a verified marker, and $base/wolfpack is a symlink to the active
  # version, so the first update never has to convert a plain directory. Nothing live is touched until the new version is complete:
  # unpack into a unique stage dir under versions/, rename it into place, then switch the link with one rename.
  mkdir -p "$base/versions" || die "cannot create $base/versions"
  stage="$base/versions/.stage-$$"
  rm -rf "$stage"
  mkdir "$stage" || die "cannot create $stage"
  tar -xzf "$tmp/bundle.tar.gz" -C "$stage" --strip-components=1 || { rm -rf "$stage"; die "could not unpack the bundle"; }
  [ -f "$stage/wolfpack.mjs" ] || { rm -rf "$stage"; die "the bundle is not a wolfpack bundle"; }
  ver="$(head -n 1 "$stage/VERSION" 2>/dev/null || true)"
  case "$ver" in ""|-*|.*|*..*|*[!0-9A-Za-z._+-]*) rm -rf "$stage"; die "the bundle has no usable VERSION" ;; esac
  if [ -f "$base/versions/$ver/.verified" ]; then
    # Same version again: the live copy is never deleted; keep it and just make sure the link points at it.
    rm -rf "$stage"
  else
    rm -rf "$base/versions/$ver" # an unverified leftover of an interrupted install
    mv "$stage" "$base/versions/$ver" || { rm -rf "$stage"; die "could not move the bundle into place"; }
    : > "$base/versions/$ver/.verified" || die "could not mark the bundle verified"
  fi
  rm -f "$base/wolfpack.lnk"
  ln -s "versions/$ver" "$base/wolfpack.lnk" || die "could not create the wolfpack link"
  if [ -d "$base/wolfpack" ] && [ ! -L "$base/wolfpack" ]; then
    # An older plain install: moved aside only now that the new version is ready (the one unavoidable gap is between these two renames).
    oldv="$(head -n 1 "$base/wolfpack/VERSION" 2>/dev/null || true)"
    case "$oldv" in ""|-*|.*|*..*|*[!0-9A-Za-z._+-]*) oldv="plain-old" ;; esac
    [ ! -e "$base/versions/$oldv" ] || oldv="$oldv-old-$$"
    : > "$base/wolfpack/.verified" 2>/dev/null || true
    mv "$base/wolfpack" "$base/versions/$oldv" || die "could not move the old install aside"
  fi
  # One rename replaces the old link: GNU mv -T, BSD mv -h, else (no such option) remove and rename.
  mv -T "$base/wolfpack.lnk" "$base/wolfpack" 2>/dev/null || mv -h "$base/wolfpack.lnk" "$base/wolfpack" 2>/dev/null || { rm -f "$base/wolfpack" && mv "$base/wolfpack.lnk" "$base/wolfpack"; } || die "could not switch the wolfpack link"
  [ "$(readlink "$base/wolfpack")" = "versions/$ver" ] || die "the wolfpack link does not point at versions/$ver"
  # The launcher path is single-quoted; a quote inside it is written as '\\''.
  qpath="$(printf '%s' "$base/wolfpack/bin/wolfpack" | sed "s/'/'\\\\\\\\''/g")"
  printf '#!/bin/sh\\nexec '"'"'%s'"'"' "$@"\\n' "$qpath" > "$bindir/wolfpack.tmp"
  chmod 755 "$bindir/wolfpack.tmp"
  mv "$bindir/wolfpack.tmp" "$bindir/wolfpack"
  say "installed wolfpack $(cat "$base/wolfpack/VERSION") in $base/wolfpack ($bindir/wolfpack)"
  case ":$PATH:" in *":$bindir:"*) ;; *) say "note: add $bindir to your PATH, for example with this line:"; echo "export PATH=\\"$bindir:\\$PATH\\"" ;; esac

  [ "$join" = 1 ] || return 0
  # The code is visible in the process list (ps) while join runs; it is single-use and short-lived (10 minutes).
  "$bindir/wolfpack" join "$hub" --code "$code"
}

main "$@"
`;
