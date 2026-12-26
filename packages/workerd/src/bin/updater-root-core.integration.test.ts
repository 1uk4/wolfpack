// wolfpack-test: no-cache
import path from "node:path";
import esbuild from "esbuild";
import { describe, expect, it } from "vitest";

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
  }, 60_000);
});
