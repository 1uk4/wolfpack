/**
 * The machine installer served by GET /v1/install (public, like the pairing page). `machine add` prints the one line that fetches it:
 *   curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <pairing code>
 * The script names no host: the hub URL and the code come from its arguments. It redeems the machine pairing code with `workerd pair`
 * (POST /v1/pair, the existing pairing machinery), which stores the machine's token. POSIX sh, so it runs on Linux and macOS.
 */
export const INSTALL_SCRIPT = `#!/bin/sh
# Wolfpack machine bootstrap: pairs this machine with a hub using a machine pairing code.
set -eu
# Note: the code is visible in the process list (ps) while this runs; it is single-use and short-lived (10 minutes).
hub=""
code=""
while [ $# -gt 0 ]; do
  case "$1" in
    --hub|--code)
      if [ $# -lt 2 ]; then echo "$1 needs a value" >&2; echo "usage: curl -fsSL <hub>/v1/install | sh -s -- --hub <hub-url> --code <pairing-code>" >&2; exit 2; fi
      if [ "$1" = "--hub" ]; then hub="$2"; else code="$2"; fi
      shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [ -z "$hub" ] || [ -z "$code" ]; then
  echo "usage: curl -fsSL <hub>/v1/install | sh -s -- --hub <hub-url> --code <pairing-code>" >&2
  exit 2
fi
if ! command -v workerd >/dev/null 2>&1; then
  echo "workerd is not installed on this machine; install Wolfpack first, then run this line again" >&2
  exit 3
fi
workerd pair "$hub" "$code"
echo "paired: start workerd to bring this machine online"
`;
