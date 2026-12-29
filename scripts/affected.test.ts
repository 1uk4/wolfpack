import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { computeAffected, summarize, loadWorkspaces, scriptsDistImports, ROOT_CONFIG } from "./affected.mjs";

const ws = loadWorkspaces(new URL("..", import.meta.url).pathname);
const run = (files: string[] | null) =>
  computeAffected(files, ws) as {
    all: boolean;
    packages: string[];
    components: string[];
    tsProjects: string[];
    consoleTests: boolean;
    tracer: boolean;
  };

describe("affected", () => {
  it("a scripts/ change builds the packages the scripts import from dist, so the scripts suite can load them", () => {
    // packages/devtools/src/preview/dev-stack-extensions.mjs loads packages/cli/dist and packages/engine/dist; CI ran scripts/ without building them
    const r = computeAffected(["scripts/merge-green.test.ts"], ws, scriptsDistImports(new URL("..", import.meta.url).pathname)) as {
      tsProjects: string[];
      scriptsTests: boolean;
    };
    expect(r.scriptsTests).toBe(true);
    for (const d of ["packages/cli", "packages/engine"]) expect(r.tsProjects).toContain(d);
    // no scripts suite, no extra builds
    const leaf = computeAffected(["packages/cli/src/x.ts"], ws, ["packages/engine"]) as { tsProjects: string[] };
    expect(leaf.tsProjects).not.toContain("packages/engine");
  });
  it("a change to only a check script or its data runs the checks: the scripts suite counts as affected", () => {
    for (const f of ["scripts/check-sizes.mjs", "scripts/walk-source.mjs", "scripts/size-baseline.json"])
      expect((run([f]) as unknown as { scriptsTests: boolean }).scriptsTests, f).toBe(true);
  });
  it("the lint rule index is checked input, not docs: it marks the lint-rules package", () => {
    expect(run(["packages/lint-rules/rules.md"]).packages).toContain("@wolfpack/lint-rules");
    expect(run(["packages/lint-rules/README.md"]).packages).toEqual([]);
  });
  it("leaf change: only that package (and dependents, none for devtools)", () => {
    const r = run(["packages/devtools/src/x.ts"]);
    expect(r.packages).toEqual(["@wolfpack/devtools"]);
    expect(r.components).toEqual([]);
    expect(r.tracer).toBe(false);
  });
  it("shared package change marks dependents transitively and their components", () => {
    const r = run(["packages/protocol/src/x.ts"]);
    for (const p of ["@wolfpack/protocol", "@wolfpack/client", "@wolfpack/wolfd", "@wolfpack/hubd", "@wolfpack/workerd", "@wolfpack/console"])
      expect(r.packages).toContain(p);
    // @wolfpack/kb depends on protocol and cli depends on kb, so cli is a transitive dependent
    expect(r.packages).toContain("@wolfpack/cli");
    expect(r.components.sort()).toEqual(["console", "hubd", "wolfd", "workerd"]);
    expect(r.tracer).toBe(true);
  });
  it("runtime flag: set for runtime packages, extensions and the tracer; not for a leaf package", () => {
    const rt = (f: string[]) => (computeAffected(f, ws) as { runtime: boolean }).runtime;
    expect(rt(["packages/kb-core/src/x.ts"])).toBe(true);
    expect(rt(["packages/foo-extension/index.ts"])).toBe(true);
    expect(rt([["deploy", "proofs", "tracer", "run-tracer.sh"].join("/")])).toBe(true); // the private tracer path, built so the public export carries no excluded path
    expect(rt(["packages/devtools/src/x.ts"])).toBe(false);
  });
  it("lockfile change marks everything", () => {
    const r = run(["pnpm-lock.yaml"]);
    expect(r.all).toBe(true);
    expect(r.packages.length).toBe(ws.length);
    expect(r.components.length).toBe(4);
    expect(r.tsProjects).toEqual(["."]);
  });
  it("the pnpm workspace file marks everything affected, like the lockfile", () => {
    const r = run(["pnpm-workspace.yaml"]);
    expect(r.all).toBe(true);
    expect(r.packages.length).toBe(ws.length);
  });
  it("workflow / root config change marks everything; unknown base marks everything", () => {
    expect(run([".github/workflows/ci.yml"]).all).toBe(true);
    expect(run(["tsconfig.json"]).all).toBe(true);
    expect(run(null).all).toBe(true);
  });
  it("docs-only change marks nothing", () => {
    const r = run(["README.md", "docs/a/b.png", "packages/kb/README.md", "docs/x.md"]);
    expect(r.all).toBe(false);
    expect(r.packages).toEqual([]);
    expect(r.components).toEqual([]);
    expect(r.tsProjects).toEqual([]);
    expect(r.tracer).toBe(false);
  });
  it("markdown under packages/agents is prompt input, not docs: it marks the agents package and its dependents", () => {
    const r = run(["packages/agents/standards/git.md"]);
    expect(r.packages).toContain("@wolfpack/agents");
    expect(r.packages).toContain("@wolfpack/wolfd");
    expect(run(["packages/agents/README.md"]).packages).toEqual([]);
  });
  it("a console-only change builds every package console declares or imports from dist (client, protocol, work)", () => {
    const r = run(["apps/console/src/shared/shell/shell.tsx"]);
    expect(r.all).toBe(false);
    expect(r.consoleTests).toBe(true);
    expect(r.tsProjects).toEqual(expect.arrayContaining(["packages/client", "packages/protocol", "packages/work"]));
  });
  it("a hubd source change marks every runtime consumer that mints hub tokens: workerd, desktop and cli", () => {
    // desktop and cli only spawn/exercise a built hubd and declare no dependency on it; the real repo's declarations must cover them
    const r = run(["packages/hubd/src/server.ts"]);
    for (const p of ["@wolfpack/workerd", "@wolfpack/desktop", "@wolfpack/cli"]) expect(r.packages, p).toContain(p);
    expect(r.tsProjects).toEqual(expect.arrayContaining(["packages/workerd", "packages/cli"]));
  });
  it("a protocol route change marks every consumer of it, including the spawn-only ones", () => {
    const r = run(["packages/protocol/src/pairing.ts"]);
    for (const p of ["@wolfpack/hubd", "@wolfpack/workerd", "@wolfpack/desktop", "@wolfpack/cli", "@wolfpack/console"]) expect(r.packages, p).toContain(p);
  });
  it("the inputs that rerun everything are exactly the ones docs/testing.md lists", () => {
    const doc = readFileSync(new URL("../docs/testing.md", import.meta.url), "utf8");
    const section = doc.split("## What makes CI rerun everything")[1]?.split("\n## ")[0] ?? "";
    const listed = [
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "package.json",
      "tsconfig*.json",
      "vitest.config",
      "turbo.json",
      ".github/workflows/**",
      "scripts/affected.*",
      ".oxlintrc.json",
      ".oxfmtrc.json",
      "knip.jsonc",
    ];
    expect(ROOT_CONFIG.length).toBe(listed.length);
    for (const f of listed) expect(section, f).toContain(f);
    for (const f of [
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "package.json",
      "tsconfig.base.json",
      "vitest.config.ts",
      "turbo.json",
      ".github/workflows/ci.yml",
      "scripts/affected.mjs",
      ".oxlintrc.json",
      ".oxfmtrc.json",
      "knip.jsonc",
    ])
      expect(run([f]).all, f).toBe(true);
  });
  it("no console tests, no extra build projects", () => {
    expect(run(["packages/devtools/src/x.ts"]).tsProjects).toEqual(["packages/devtools"]);
  });
  it("a huge change list marks everything and keeps the CI output small", () => {
    const many = Array.from({ length: 20000 }, (_, i) => `packages/protocol/src/gen/f${i}.ts`);
    const r = run(many);
    expect(r.all).toBe(true);
    expect(JSON.stringify(summarize(r)).length).toBeLessThan(5000);
    expect(summarize(run(["packages/devtools/src/x.ts"])).all).toBe(false);
    expect(summarize(r)).not.toHaveProperty("changedFiles");
  });
});
