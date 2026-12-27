#!/usr/bin/env bash
# Root update proof with REAL systemd and polkit: install, update to a second local bundle, forced rollback with a broken hubd, the polkit rule,
# the oneshot dry run. The bundles are the REAL install bundle (scripts/install/build-install-bundle.mjs: layout, root core, launch.sh, wolfd-unit.sh)
# with small stand-ins for the long-running processes only (hubd, workerd, wolfd.mjs: the real ones need a hub, tokens and a wolf config).
# REAL deploy/update/ files and units. Local only; needs docker and `pnpm build:packages`. PROOF_BUNDLE=<wolfpack-bundle-*.tar.gz> reuses a prebuilt
# bundle (skips the slow console build). Prints UPDATE PROOF OK. Exit 2 = docker not available (proof NOT run). (work-wolfpack-KpWRQGm)
set -euo pipefail
export COPYFILE_DISABLE=1 # a macOS tar would add ._* files
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
{ command -v docker >/dev/null && docker info >/dev/null 2>&1; } || { echo "docker is not available: proof NOT run" >&2; exit 2; }
W=$(mktemp -d)
trap '[ -n "${PROOF_KEEP:-}" ] && exit 0; docker rm -f update-root-proof >/dev/null 2>&1 || true; docker rmi wolfpack-update-root-proof >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
docker build -q -t wolfpack-update-root-proof "$ROOT/deploy/proofs/update" >/dev/null
mkdir -p "$W/www"
if [ -n "${PROOF_BUNDLE:-}" ]; then cp "$PROOF_BUNDLE" "$W/base.tar.gz"
else (cd "$ROOT" && node scripts/install/build-install-bundle.mjs --out "$W/a" --version 1.0.0 >/dev/null) && cp "$W/a/wolfpack-bundle-1.0.0.tar.gz" "$W/base.tar.gz"; fi
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
# 1.0.0 and 2.0.0 are healthy; 3.0.0 has a hubd that exits at start (the forced rollback).
mk() {
  local v=$1 t="$W/t-$1"
  mkdir -p "$t"; tar -xzf "$W/base.tar.gz" -C "$t"
  local b="$t/wolfpack"
  [ -f "$b/workerd/updater-root-core.mjs" ] && [ -x "$b/wolfd/launch.sh" ] && [ -x "$b/workerd/wolfd-unit.sh" ] && [ -f "$b/console/index.html" ] || { echo "the real bundle lacks the root files" >&2; exit 1; }
  [ -f "$b/extensions/STAMP" ] && [ -f "$b/extensions/KEYS" ] && [ -f "$b/extensions/wolfpack-memory/index.js" ] || { echo "the real bundle has no extensions/KEYS, STAMP and memory" >&2; exit 1; }
  # each bundle version carries its own memory extension build: a different marker and content hash (STAMP = "<version> <hash>")
  echo "// memory $v" >> "$b/extensions/wolfpack-memory/index.js"
  echo "$v h$(echo "$v" | tr -d .)" > "$b/extensions/STAMP"
  echo "$v" > "$b/VERSION"; echo "{\"schema\":1,\"version\":\"$v\"}" > "$b/versions.json"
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
  echo 'import http from "node:http";import fs from "node:fs";const v=JSON.parse(fs.readFileSync(new URL("./versions.json",import.meta.url))).version;http.createServer((q,r)=>r.end(JSON.stringify({ok:true,bundle:v}))).listen(+process.env.WORKERD_PORT,"127.0.0.1")' > "$b/workerd.mjs"
  # A stand-in wolfd: creates its serve socket (--config F --socket PATH) like the real one. The real wolfd/launch.sh execs it.
  echo 'import net from "node:net";const i=process.argv.indexOf("--socket");net.createServer().listen(process.argv[i+1])' > "$b/wolfd/wolfd.mjs"
  tar -czf "$W/www/$v.tar.gz" -C "$t" wolfpack
  echo "$(sha "$W/www/$v.tar.gz")  x" > "$W/www/$v.tar.gz.sha256"
}
for v in 1.0.0 2.0.0 3.0.0; do mk "$v"; done
docker run -d --name update-root-proof --privileged --cgroupns=host --tmpfs /run --tmpfs /run/lock -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  -v "$W/www:/srv/proof:ro" -v "$ROOT/deploy:/opt/deploy:ro" wolfpack-update-root-proof >/dev/null
s=""
for _ in $(seq 1 30); do s=$(docker exec update-root-proof systemctl is-system-running 2>/dev/null || true); case "$s" in running|degraded) break ;; esac; sleep 1; done
echo "systemd in the container: $s"
docker exec update-root-proof bash /opt/deploy/proofs/update/update-proof-inner.sh
