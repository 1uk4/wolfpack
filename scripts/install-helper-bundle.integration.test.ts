// wolfpack-test: no-cache
import { mkdtempSync, rmSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import * as esbuild from "esbuild";
import { describe, expect, it, onTestFinished } from "vitest";
// @ts-expect-error plain .mjs script
import { buildHelper } from "./install/helper-bundle.mjs";

describe("the helper's confirm program in the bundle", () => {
  it("is one file that loads nothing from disk but Node's own modules", async () => {
    const top = mkdtempSync(path.join(tmpdir(), "wfh-bundle-"));
    onTestFinished(() => rmSync(top, { recursive: true, force: true }));
    const loaded: Record<string, string[]> = {};
    const recording = {
      async build(options: esbuild.BuildOptions) {
        const built = await esbuild.build({ ...options, metafile: true });
        for (const [file, output] of Object.entries(built.metafile!.outputs)) loaded[path.basename(file)] = output.imports.map((i) => i.path);
      },
    };
    const common = { bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "warning" };
    await buildHelper({ esbuild: recording, common, root: path.join(import.meta.dirname, ".."), top });
    expect(loaded["confirm.mjs"]).toContain("node:net");
    expect(loaded["confirm.mjs"]!.filter((name) => !isBuiltin(name))).toEqual([]);
  });
});
