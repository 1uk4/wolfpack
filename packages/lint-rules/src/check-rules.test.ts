import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkRules, renderRules } from "./check-rules.mjs";
// @ts-expect-error plain .mjs
import { targetOf } from "./scope.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const entry = {
  id: "no-secret",
  enforces: "Nothing imports secret.",
  why: "It is secret.",
  files: ["packages/**"],
  deny: [{ path: "packages/a/src/secret" }],
  allow: [{ path: "packages/a/src/secret/**", reason: "the folder itself" }],
  examples: { good: [{ file: "packages/a/src/x.ts", code: "" }], bad: [{ file: "packages/a/src/x.ts", code: "" }] },
};
const external = [{ id: "check-x", script: "scripts/check-x.mjs", enforces: "x", why: "y", runs: "CI" }];
const config = { jsPlugins: ["./packages/lint-rules/src/index.mjs"], rules: { "wp/boundaries": "error" } };

/** Problems of a repo that is correct except for what the arguments change. */
function problems({ e = {}, files = {}, cfg = config, ext = external, stale = false }: Record<string, any> = {}): string[] {
  const root = mkdtempSync(join(tmpdir(), "check-rules-"));
  dirs.push(root);
  const rules = { boundaries: { runs: "pnpm lint", entries: [{ ...entry, ...e }] } };
  const all: Record<string, string> = {
    ".oxlintrc.json": JSON.stringify(cfg),
    "packages/a/src/secret/s.ts": "",
    "scripts/check-x.mjs": "",
    "packages/lint-rules/rules.md": stale ? "old" : renderRules(rules, ext),
    ...files,
  };
  for (const [p, c] of Object.entries(all)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return checkRules(root, { rules, external: ext, files: Object.keys(all), runExamples: () => [], coverage: () => [] });
}

// Built from parts so that this file holds no disable comment itself.
const off = "oxlint-" + "disable";
const source = (text: string) => ({ files: { "packages/a/src/x.ts": text } });

describe("check:rules", () => {
  it("accepts a complete repo, with disable comments that name other rules", () => {
    expect(problems(source(`// ${off}-next-line no-console -- wp/boundaries is only mentioned\n`))).toEqual([]);
  });
  it("reports a comment that disables a wp rule, by name or blanket, in each form", () => {
    for (const comment of [
      `// ${off}-next-line wp/boundaries`,
      `// eslint-${"disable"}-line no-console, wp/boundaries`,
      `// ${off}-next-line`,
      `foo(); // ${off}-line -- reason`,
      `/* ${off} */`,
      `{/* ${off}-next-line\n  -- reason */}`,
    ])
      expect(problems(source(`${comment}\n`)), comment).toEqual([expect.stringContaining("packages/a/src/x.ts:1")]);
  });
  it("reports an entry without docs or without both kinds of example", () => {
    expect(problems({ e: { why: "" } })).toEqual([expect.stringContaining("no-secret: missing why")]);
    expect(problems({ e: { examples: { good: entry.examples.good, bad: [] } } })).toEqual([expect.stringContaining("no bad example")]);
  });
  it("reports a files glob, deny path or allow path that matches nothing, and an allow without a reason", () => {
    expect(problems({ e: { files: ["packages/**", "gone/**"] } })).toEqual([expect.stringContaining("gone/**")]);
    expect(problems({ e: { deny: [{ path: "packages/gone" }] } })).toEqual([expect.stringContaining("packages/gone")]);
    expect(problems({ e: { allow: [{ path: "gone.ts", reason: "r" }] } })).toEqual([expect.stringContaining("gone.ts")]);
    expect(problems({ e: { allow: [{ path: "scripts/**" }] } })).toEqual([expect.stringContaining("without a reason")]);
  });
  it("reports a matcher it does not know, which would silently ban nothing", () => {
    expect(problems({ e: { deny: [{ pathh: "x" }] } })).toEqual([expect.stringContaining("unknown matcher")]);
  });
  it("reports a layers, imported or runtimeOnly setting that would silently ban nothing or too little", () => {
    const layers = (allowed: Record<string, string[]>) => ({ deny: [{ layers: { root: "packages/a/src", allowed } }] });
    expect(problems({ e: layers({ secret: [] }) })).toEqual([]);
    expect(problems({ e: layers({ secret: [], gone: [] }) })).toEqual([expect.stringContaining("packages/a/src/gone")]);
    expect(problems({ e: layers({ secret: ["typo"] }) })).toEqual([expect.stringContaining("typo")]);
    expect(problems({ e: { deny: [{ imported: { path: "packages/gone", name: "x" } }] } })).toEqual([expect.stringContaining("packages/gone")]);
    expect(problems({ e: { deny: [{ imported: { path: "packages/a/src/secret" } }] } })).toEqual([expect.stringContaining("without a name")]);
    expect(problems({ e: { runtimeOnly: "false" } })).toEqual([expect.stringContaining("runtimeOnly")]);
  });
  it("reports a key it does not know on an entry, which would be silently ignored", () => {
    expect(problems({ e: { runtimeonly: true } })).toEqual([expect.stringContaining("unknown key: runtimeonly")]);
    expect(problems({ e: { excpt: [] } })).toEqual([expect.stringContaining("unknown key: excpt")]);
  });
  it("reports an imported matcher without a path", () => {
    expect(problems({ e: { deny: [{ imported: { name: "x" } }] } })).toEqual([expect.stringContaining("imported without a path")]);
  });
  it("reports a rule that .oxlintrc.json does not enforce", () => {
    expect(problems({ cfg: { ...config, rules: {} } })).toEqual([expect.stringContaining("wp/boundaries")]);
    expect(problems({ cfg: { ...config, jsPlugins: [] } })).toEqual([expect.stringContaining("jsPlugins")]);
  });
  it("reports a check script without an index entry, and an entry without its script", () => {
    expect(problems({ files: { "scripts/check-new.mjs": "" } })).toEqual([expect.stringContaining("scripts/check-new.mjs")]);
    expect(problems({ ext: [...external, { ...external[0], id: "check-old", script: "scripts/check-old.mjs" }] })).toEqual([
      expect.stringContaining("scripts/check-old.mjs"),
    ]);
  });
  it("reports a stale rules.md", () => {
    expect(problems({ stale: true })).toEqual([expect.stringContaining("rules.md")]);
  });
});

describe("import targets", () => {
  it("leads an alias or a workspace package specifier to its repo path", () => {
    const root = mkdtempSync(join(tmpdir(), "check-rules-"));
    dirs.push(root);
    mkdirSync(join(root, "packages/p"), { recursive: true });
    const exports = { "./testing": "./dist/kit/index.js", "./*": { types: "./dist/*.d.ts", default: "./dist/*.js" } };
    writeFileSync(join(root, "packages/p/package.json"), JSON.stringify({ name: "@wolfpack/p", exports }));
    const from = (spec: string) => targetOf(spec, "apps/console/src/x.ts", root);
    expect(from("@/systems/thread")).toBe("apps/console/systems/thread");
    expect(from("@wolfpack/p/testing")).toBe("packages/p/src/kit/index.js");
    expect(from("@wolfpack/p/a/b")).toBe("packages/p/src/a/b.js");
    expect(from("./y.js")).toBe("apps/console/src/y.js");
    expect(from("zod")).toBeUndefined();
  });
});
