/**
 * Put Photon's WebAssembly beside a bundled wolfd (work-wolfpack-TJwpHzb): the read tool loads it from there to resize large images,
 * since a bundle has no node_modules to resolve the package from. Taken from the pi-durable the engine is built against.
 */
import { copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function copyImageWasm(dir) {
  const engine = createRequire(fileURLToPath(new URL("../../packages/engine/package.json", import.meta.url)));
  const durable = createRequire(engine.resolve("@earendil-works/pi-durable"));
  copyFileSync(durable.resolve("@silvia-odwyer/photon/photon_rs_bg.wasm"), path.join(dir, "photon_rs_bg.wasm"));
}
