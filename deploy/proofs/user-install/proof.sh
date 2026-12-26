#!/usr/bin/env bash
# User-install update proof (work-wolfpack-7jeDQ9o): REAL systemd with a user manager and linger in a throw-away privileged container.
# Builds bundles A (0.9.1), B (0.9.2, only the version differs) and C (0.9.3, workerd exits at start), serves them and their manifests on loopback
# inside the container (WOLFPACK_UPDATE_MANIFEST_URL), then checks: an old plain install converts on its first workerd start; a fresh installer run
# lays out versions/<v> + symlink; an auto-mode update A -> B is healthy with previous=A; switching the manifest to C rolls back to B.
# Needs docker and `pnpm build:packages` done. Prints USER-INSTALL PROOF OK. Usage: deploy/proofs/user-install/proof.sh
set -euo pipefail
export COPYFILE_DISABLE=1 # a macOS tar would add ._* files, and the updater wants one top-level dir
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
W=$(mktemp -d); NAME=wp-user-install-proof-$$; IMG=wp-user-install-proof-$$
trap 'docker rm -f $NAME >/dev/null 2>&1 || true; docker rmi $IMG >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
docker build -q -f "$ROOT/deploy/proofs/user-install/Dockerfile" -t $IMG "$ROOT/deploy/proofs/user-install" >/dev/null

mkdir -p "$W/srv"
(cd "$ROOT" && node scripts/install/build-install-bundle.mjs --out "$W/a" --version 0.9.1 >/dev/null)
repack() { # repack VERSION [broken]: A's bundle with another version (and optionally a workerd that exits at start)
  t=$(mktemp -d); tar -xzf "$W/a/wolfpack-bundle-0.9.1.tar.gz" -C "$t"
  echo "$1" > "$t/wolfpack/VERSION"; sed -i.bak "s/0\.9\.1/$1/g" "$t/wolfpack/versions.json"; rm -f "$t/wolfpack/versions.json.bak"
  [ "${2:-}" = broken ] && echo 'console.error("boom: cannot start"); process.exit(1);' > "$t/wolfpack/workerd.mjs"
  tar -czf "$W/srv/bundle-$1.tar.gz" -C "$t" wolfpack; rm -rf "$t"
}
cp "$W/a/wolfpack-bundle-0.9.1.tar.gz" "$W/srv/bundle-0.9.1.tar.gz"; repack 0.9.2; repack 0.9.3 broken
for v in 0.9.1 0.9.2 0.9.3; do
  h=$(shasum -a 256 "$W/srv/bundle-$v.tar.gz" | cut -d' ' -f1); echo "$h  bundle-$v.tar.gz" > "$W/srv/bundle-$v.tar.gz.sha256"
  printf '{"schema":2,"components":{},"bundle":{"version":"%s","url":"http://127.0.0.1:8099/bundle-%s.tar.gz","sha256":"%s","publishedAt":"2026-01-01T00:00:00Z"}}\n' "$v" "$v" "$h" > "$W/srv/manifest-$v.json"
done
cp "$W/srv/manifest-0.9.1.json" "$W/srv/stable.json"
# The installer exactly as hubd serves it.
(cd "$ROOT" && node --experimental-strip-types --no-warnings -e 'import("./packages/hubd/src/server/pages/install-script.ts").then(m=>process.stdout.write(m.INSTALL_SCRIPT))' > "$W/install.sh")
cat > "$W/server.mjs" <<'JS'
// One loopback server: the bundles + stable.json, and a 200 for everything else (stands in for the hub: /healthz, /v1/link).
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
http.createServer((q, r) => { const f = path.join("/srv/work/srv", path.basename(new URL(q.url, "http://x").pathname));
  if (fs.existsSync(f) && fs.statSync(f).isFile()) return r.end(fs.readFileSync(f)); r.end("{}"); }).listen(8099, "127.0.0.1");
JS
cp "$ROOT/deploy/proofs/user-install/inner.sh" "$W/inner.sh"
docker run -d --name $NAME --privileged --cgroupns=host --tmpfs /run --tmpfs /run/lock -v /sys/fs/cgroup:/sys/fs/cgroup:rw -v "$W:/srv/work" $IMG >/dev/null
for i in $(seq 1 30); do s=$(docker exec $NAME systemctl is-system-running 2>/dev/null || true); case "$s" in running|degraded) break ;; esac; sleep 1; done
echo "systemd in the container: $s"
docker exec $NAME bash /srv/work/inner.sh
