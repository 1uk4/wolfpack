#!/usr/bin/env bash
# Root update proof with REAL systemd and polkit: install, update to a second local bundle, forced rollback with a broken hubd, the polkit rule,
# the oneshot dry run. Fake bundles (stub hubd/workerd/wolfd), the REAL oneshot core, REAL deploy/update/ files and units. Local only; needs docker.
# Prints UPDATE PROOF OK. Exit 2 = docker not available (proof NOT run). (work-wolfpack-KpWRQGm)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
{ command -v docker >/dev/null && docker info >/dev/null 2>&1; } || { echo "docker is not available: proof NOT run" >&2; exit 2; }
W=$(mktemp -d)
trap '[ -n "${PROOF_KEEP:-}" ] && exit 0; docker rm -f update-root-proof >/dev/null 2>&1 || true; docker rmi wolfpack-update-root-proof >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
docker build -q -t wolfpack-update-root-proof "$ROOT/deploy/proofs/update" >/dev/null
# The real oneshot core, bundled the way deploy/workerd/build-bundle.mjs does.
(cd "$ROOT" && node --input-type=module -e '
import esbuild from "esbuild";
const [root, out] = process.argv.slice(1);
await esbuild.build({ entryPoints: [root + "/packages/workerd/src/bin/updater-root-core.ts"], outfile: out, bundle: true, platform: "node", format: "esm", target: "node22", banner: { js: "import { createRequire as __cr } from \"node:module\"; const require = __cr(import.meta.url);" }, logLevel: "error" });' "$ROOT" "$W/core.mjs")
mkdir -p "$W/www"
# Stub bundles. 1.0.0 and 2.0.0 are healthy; 3.0.0 has a hubd that exits at start (the forced rollback).
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
mk() {
  local v=$1 b="$W/b-$1"
  mkdir -p "$b/hubd" "$b/workerd" "$b/wolfd" "$b/console"
  echo "{\"schema\":1,\"version\":\"$v\"}" > "$b/versions.json"
  echo '<html>console</html>' > "$b/console/index.html"
  cp "$W/core.mjs" "$b/workerd/updater-root-core.mjs"
  if [ "$v" = 3.0.0 ]; then
    echo 'process.exit(1)' > "$b/hubd/hubd.mjs"
  else
    # A stand-in hubd: listens, says READY and WATCHDOG to systemd (the real unit is Type=notify with WatchdogSec), serves /healthz and the console index.
    cat > "$b/hubd/hubd.mjs" <<'JS'
import http from "node:http";
import { execFile } from "node:child_process";
const ping = (m) => execFile("systemd-notify", [m], () => {});
http.createServer((q, r) => (q.url === "/healthz" ? r.end("{}") : r.end("<html>console</html>"))).listen(+process.env.HUBD_PORT, process.env.HUBD_HOST, () => {
  ping("--ready");
  setInterval(() => ping("WATCHDOG=1"), 10000);
});
JS
  fi
  echo 'import http from "node:http";import fs from "node:fs";const v=JSON.parse(fs.readFileSync(new URL("../versions.json",import.meta.url))).version;http.createServer((q,r)=>r.end(JSON.stringify({ok:true,bundle:v}))).listen(+process.env.WORKERD_PORT,"127.0.0.1")' > "$b/workerd/workerd.mjs"
  # A stand-in wolfd: creates its serve socket (--socket PATH) like the real one.
  printf '#!/bin/sh\nexec node -e "require(\\"net\\").createServer().listen(process.argv[1])" "$2"\n' > "$b/wolfd/launch.sh"
  chmod +x "$b/wolfd/launch.sh"
  tar -czf "$W/www/$v.tar.gz" -C "$b" .
  echo "$(sha "$W/www/$v.tar.gz")  x" > "$W/www/$v.tar.gz.sha256"
}
for v in 1.0.0 2.0.0 3.0.0; do mk "$v"; done
docker run -d --name update-root-proof --privileged --cgroupns=host --tmpfs /run --tmpfs /run/lock -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  -v "$W/www:/srv/proof:ro" -v "$ROOT/deploy:/opt/deploy:ro" wolfpack-update-root-proof >/dev/null
s=""
for _ in $(seq 1 30); do s=$(docker exec update-root-proof systemctl is-system-running 2>/dev/null || true); case "$s" in running|degraded) break ;; esac; sleep 1; done
echo "systemd in the container: $s"
docker exec update-root-proof bash /opt/deploy/proofs/update/update-proof-inner.sh
