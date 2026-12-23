import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { findSdkUrl, sdkAnchors } from "../../engine/src/providers/adapters/claude-agent-sdk.js";

/**
 * Deployed extension bundles (<den>/extensions/wolfpack-memory/index.js) have no
 * node_modules above them. The engine's claude-agent-sdk (subscription tier)
 * must still resolve — from the harness' own tree — or consolidate 502s.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const engineAdapter = path.join(repoRoot, "packages/engine/src/providers/adapters/claude-agent-sdk.ts");

describe("engine claude-agent-sdk resolution from a deployed bundle", () => {
  let tmp: string;
  let bundle: string;
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-res-"));
    fs.mkdirSync(path.join(tmp, "den/packages/memory-extension"), { recursive: true });
    bundle = path.join(tmp, "den/extensions/wolfpack-memory/index.js");
    // Same esbuild shape as the extension bundling in bundle.ts.
    await esbuild.build({
      entryPoints: [engineAdapter],
      outfile: bundle,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node20",
      logLevel: "silent",
    });
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** Run loadQuery() from the bundle, launched by a harness script at `harnessDir`. */
  const run = (harnessDir: string) => {
    fs.mkdirSync(harnessDir, { recursive: true });
    const harness = path.join(harnessDir, "entry.cjs");
    fs.writeFileSync(
      harness,
      `require(${JSON.stringify(bundle)}).loadQuery()
      .then((q) => console.log("RESULT:" + q.name))
      .catch((e) => console.log("RESULT:ERR " + e.message));`,
    );
    const cwd = path.join(tmp, "elsewhere");
    fs.mkdirSync(cwd, { recursive: true });
    const env = { ...process.env, NODE_PATH: "" };
    const out = execFileSync(process.execPath, [harness], { cwd, env, encoding: "utf8" });
    return out
      .split("\n")
      .find((l) => l.startsWith("RESULT:"))!
      .slice(7);
  };

  it("resolves the SDK from the harness' node_modules, not the extension's location", () => {
    const harnessDir = path.join(tmp, "wolf/agent");
    const sdk = path.join(harnessDir, "node_modules/@anthropic-ai/claude-agent-sdk");
    fs.mkdirSync(sdk, { recursive: true });
    fs.writeFileSync(path.join(sdk, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", version: "0.0.0", main: "index.js" }));
    fs.writeFileSync(path.join(sdk, "index.js"), "exports.query = function stubQuery() {};");
    expect(run(harnessDir)).toBe("stubQuery");
  });

  it("findSdkUrl returns undefined when no anchor has the SDK (hermetic)", () => {
    const empty = fs.mkdtempSync(path.join(tmp, "empty-"));
    expect(findSdkUrl("@anthropic-ai/claude-agent-sdk", [empty])).toBeUndefined();
  });

  // Skipped (visibly) when this machine has a real global SDK, which resolves legitimately.
  const hasGlobal = !!findSdkUrl("@anthropic-ai/claude-agent-sdk", [path.join(path.dirname(process.execPath), "..", "lib")]);
  it.skipIf(hasGlobal)("the load error names what it tried", () => {
    const r = run(path.join(tmp, "bare/agent"));
    expect(r).toContain("could not be loaded");
    expect(r).toContain("Tried:");
  });

  it("anchor order: argv1 → NODE_PATH → global → cwd (global beats cwd)", () => {
    const stub = (root: string, version: string) => {
      const d = path.join(root, "node_modules/@anthropic-ai/claude-agent-sdk");
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", version, main: "index.js" }));
      fs.writeFileSync(path.join(d, "index.js"), `exports.version = ${JSON.stringify(version)};`);
    };
    const harness = path.join(tmp, "order/harness");
    const np = path.join(tmp, "order/np");
    const prefix = path.join(tmp, "order/prefix"); // execPath = prefix/bin/node → lib = prefix/lib
    const globalLib = path.join(prefix, "lib");
    const cwd = path.join(tmp, "order/cwd");
    for (const d of [harness, np, globalLib, cwd]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(harness, "entry.cjs"), "");
    const src = { argv1: path.join(harness, "entry.cjs"), nodePath: path.join(np, "node_modules"), execPath: path.join(prefix, "bin/node"), cwd };
    const anchors = sdkAnchors(src);
    expect(anchors).toEqual([fs.realpathSync(harness), np, path.resolve(globalLib), cwd]);

    const versionAt = (a: string[]) => {
      const url = findSdkUrl("@anthropic-ai/claude-agent-sdk", a)!;
      return JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(url).pathname), "package.json"), "utf8")).version;
    };
    stub(globalLib, "global");
    stub(cwd, "cwd");
    expect(versionAt(anchors)).toBe("global"); // not "cwd"
    stub(np, "nodepath");
    expect(versionAt(anchors)).toBe("nodepath");
    stub(harness, "harness");
    expect(versionAt(anchors)).toBe("harness");
  });
});

describe("harness bundle with the bridge", () => {
  it("bundles the claude-stateless provider with its Agent SDK import stubbed (no top-level require of the SDK)", async () => {
    const { stubBridgeSdkPlugin } = await import("./bundle.js");
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-bundle-"));
    try {
      const entry = path.join(repoRoot, "packages/engine/src/providers/claude-stateless.ts");
      const file = path.join(out, "b.cjs");
      await esbuild.build({
        entryPoints: [entry],
        outfile: file,
        bundle: true,
        platform: "node",
        format: "cjs",
        target: "node20",
        external: ["@anthropic-ai/claude-agent-sdk"],
        plugins: [stubBridgeSdkPlugin()],
        logLevel: "silent",
      });
      expect(fs.readFileSync(file, "utf8")).not.toMatch(/require\("@anthropic-ai\/claude-agent-sdk"\)/);
      // Loads from an empty dir with no NODE_PATH, i.e. without the SDK resolvable.
      const res = execFileSync(process.execPath, ["-e", `const m=require(${JSON.stringify(file)});console.log("RESULT:"+typeof m.claudeStatelessFactory)`], {
        cwd: out,
        env: { ...process.env, NODE_PATH: "" },
        encoding: "utf8",
      });
      expect(res).toContain("RESULT:function");
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});

describe("harness bundle: pi-coding-agent stub for the bridge packages", () => {
  it("stubs @earendil-works/pi-coding-agent for importers under pi-claude-bridge-stateless (git install layout, npm and pnpm)", async () => {
    const { stubBridgeSdkPlugin } = await import("./bundle.js");
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-pca-"));
    try {
      const nm = path.join(out, "node_modules");
      // A real pi-coding-agent whose config.js dies at load under CJS, as the real one does.
      fs.mkdirSync(path.join(nm, "@earendil-works", "pi-coding-agent"), { recursive: true });
      fs.writeFileSync(path.join(nm, "@earendil-works", "pi-coding-agent", "package.json"), '{"name":"@earendil-works/pi-coding-agent","main":"index.js"}');
      fs.writeFileSync(path.join(nm, "@earendil-works", "pi-coding-agent", "index.js"), 'throw new Error("real pi-coding-agent was bundled");');
      // npm/git layout, and pnpm's (the package lands under .pnpm/<name>@<url>/node_modules/pi-claude-bridge).
      for (const [i, dir] of ["pi-claude-bridge-stateless", ".pnpm/pi-claude-bridge@https+++codeload.github.com+x/node_modules/pi-claude-bridge"].entries()) {
        fs.mkdirSync(path.join(nm, dir, "dist"), { recursive: true });
        fs.writeFileSync(
          path.join(nm, dir, "dist", "skills.js"),
          'import { formatSkillsForPrompt } from "@earendil-works/pi-coding-agent"; export const f = formatSkillsForPrompt;',
        );
        const file = path.join(out, `bridge-${i}.cjs`);
        await esbuild.build({
          entryPoints: [path.join(nm, dir, "dist", "skills.js")],
          outfile: file,
          bundle: true,
          platform: "node",
          format: "cjs",
          target: "node20",
          plugins: [stubBridgeSdkPlugin()],
          logLevel: "silent",
        });
        expect(
          execFileSync(process.execPath, ["-e", `console.log("RESULT:"+typeof require(${JSON.stringify(file)}).f)`], { cwd: out, encoding: "utf8" }),
        ).toContain("RESULT:function");
      }
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);
});
