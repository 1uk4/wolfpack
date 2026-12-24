#!/usr/bin/env node
// Entry of the root oneshot (deploy/update/wolfpack-update@.service). Installed to /opt/wolfpack/update/ by setup.sh together with core.mjs (the
// bundle's workerd/updater-root-core.mjs, copied by `setup.sh install --bundle <dir>`: root never runs code a later update unpacked on its own).
// usage: updater-root.mjs run|rollback [--dry-run] | seed [--file F --sha256 H]
const instance = process.argv[2];
if (instance !== "run" && instance !== "rollback" && instance !== "seed") {
  console.error("usage: updater-root.mjs run|rollback [--dry-run] | seed [--file F --sha256 H]");
  process.exit(64);
}
if (typeof process.getuid === "function" && process.getuid() !== 0 && process.env.UPDATER_ROOT_ALLOW_NON_ROOT !== "1") {
  console.error("updater-root.mjs must run as root (through wolfpack-update@.service)");
  process.exit(77);
}
const { main } = await import(new URL("./core.mjs", import.meta.url).href);
process.exit(await main(process.argv.slice(2), process.env));
