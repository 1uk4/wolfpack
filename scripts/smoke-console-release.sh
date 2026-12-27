#!/usr/bin/env bash
# Smoke the static console payload (work-wolfpack-HGo7YBr). Usage: smoke-console-release.sh <export dir>
# 1. static: index.html is html and the bundle carries the #/pair route. 2. served: a hubd on a free loopback port with temp data and
# HUBD_STATIC_DIR=<dir> answers GET / with 200 html. Step 2 runs when hubd is built (HUBD_SMOKE_CLI overrides packages/hubd/dist/cli/cli.js).
set -euo pipefail
DIR=${1:?export dir}
[ -f "$DIR/index.html" ] || { echo "console smoke: no $DIR/index.html" >&2; exit 1; }
grep -qi '<html' "$DIR/index.html" || { echo "console smoke: index.html is not html" >&2; exit 1; }
grep -rlF '/pair' "$DIR/_next" >/dev/null 2>&1 || { echo "console smoke: no #/pair route in the bundle" >&2; exit 1; }
CLI=${HUBD_SMOKE_CLI:-"$(cd "$(dirname "$0")/.." && pwd)/packages/hubd/dist/cli/cli.js"}
if [ ! -f "$CLI" ]; then echo "console smoke OK (static checks; hubd not built, served check skipped)"; exit 0; fi
PORT=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
WORK=$(mktemp -d)
HUBD_STATIC_DIR="$DIR" node "$CLI" serve --data-dir "$WORK/data" --host 127.0.0.1 --port "$PORT" >"$WORK/log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true; wait $PID 2>/dev/null || true; rm -rf "$WORK"' EXIT
code=""
for _ in $(seq 1 40); do
  code=$(curl --noproxy '*' -s -o "$WORK/body" -m 3 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || true)
  [ "$code" = 200 ] && break
  kill -0 $PID 2>/dev/null || { echo "console smoke: hubd exited"; tail -20 "$WORK/log"; exit 1; }
  sleep 0.5
done
{ [ "$code" = 200 ] && grep -qi '<html' "$WORK/body"; } || { echo "console smoke: GET / -> ${code:-none}"; tail -20 "$WORK/log"; exit 1; }
echo "console smoke OK (hub served index.html at /, #/pair route in the bundle)"
