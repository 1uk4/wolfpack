// wolfpack-test: no-cache
import path from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import esbuild from "esbuild";
import { describe, expect, it } from "vitest";
import { oneshotDrains } from "../services/updater/request.js";

// Same esbuild options as the updater-root-core block in scripts/install/build-install-bundle.mjs.
describe("updater-root-core bundle", () => {
  it("is one self-contained file: it imports nothing but node: builtins (root runs it with no node_modules)", async () => {
    const root = path.resolve(import.meta.dirname, "../../../..");
    const r = await esbuild.build({
      entryPoints: [path.join(root, "packages/workerd/src/services/updater/root-oneshot.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      write: false,
      outfile: "out.mjs",
      metafile: true,
      logLevel: "silent",
      external: ["bufferutil", "utf-8-validate", "onnxruntime-node", "@huggingface/tokenizers"],
    });
    const out = Object.values(r.metafile.outputs)[0]!;
    const imports = out.imports.map((i) => i.path);
    expect(imports.filter((p) => !p.startsWith("node:"))).toEqual([]);
    const host = mkdtempSync(path.join(tmpdir(), "core-"));
    try {
      mkdirSync(path.join(host, "update"));
      expect(oneshotDrains(host)).toBe(false);
      writeFileSync(path.join(host, "update", "core.mjs"), "export const main = () => 0;");
      expect(oneshotDrains(host)).toBe(false);
      writeFileSync(path.join(host, "update", "core.mjs"), r.outputFiles![0]!.text);
      expect(oneshotDrains(host)).toBe(true);
    } finally {
      rmSync(host, { recursive: true, force: true });
    }
  }, 60_000);
});
