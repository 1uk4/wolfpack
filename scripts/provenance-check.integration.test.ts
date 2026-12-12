import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { findBlocks, parseClasses, refineBlocks, tagOf, upstreamRanges } from "./provenance-check.mjs";

const script = resolve(__dirname, "provenance-check.mjs");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const DOC = `# Doc
## Files per class

<details><summary>(a) Copied, unchanged</summary>

- \`a/one.ts\` (since removed: note)
- \`a/two.ts\`

</details>

<details><summary>(b) Copied, modified (lines)</summary>

- \`b/three.ts\` (+3 / -1 of 18)

</details>

<details><summary>(c) New in wolfpack</summary>

- \`c/four.ts\`

</details>

<details><summary>Upstream files removed (paths in upstream)</summary>

- \`z/gone.ts\`

</details>

## Next
- \`not/a/class.ts\`
`;

describe("provenance-check", () => {
	it("parses the (a)/(b)/(c) lists and ignores other sections", () => {
		expect(parseClasses(DOC)).toEqual({ a: ["a/one.ts", "a/two.ts"], b: ["b/three.ts"], c: ["c/four.ts"] });
	});

	it("tags blocks by the 70% rule, with class members as their own blocks", () => {
		const texts = ["const A = 1;", "const B = 2;", "class K {", "\tfoo() {", "\t\treturn 1;", "\t}", "}"];
		const blocks = findBlocks(texts).map((b: { name: string; start: number; end: number }) => [b.name, b.start, b.end]);
		expect(blocks).toEqual([
			["const A = 1;", 0, 1],
			["const B = 2;", 1, 2],
			["class K {", 2, 3],
			["  foo() {", 3, 7],
		]);
		expect(tagOf(0, 10)).toBe("wolfpack");
		expect(tagOf(7, 3)).toBe("upstream");
		expect(tagOf(5, 5)).toBe("mixed");
		expect(tagOf(3, 7)).toBe("wolfpack");
	});

	it("splits an oversized block into its nested functions and lists upstream ranges of a mixed one", () => {
		const texts = ["function big() {", "\tconst a = 1;", "\tfunction one() {", "\t\treturn 1;", "\t}", "\tfunction two() {", "\t\treturn 2;", "\t}", "}"];
		const top = findBlocks(texts);
		expect(top.map((b: { start: number; end: number }) => [b.start, b.end])).toEqual([[0, 9]]);
		const leaves = refineBlocks(texts, top, 5).map((b: { name: string; start: number; end: number }) => [b.name.trim(), b.start, b.end]);
		expect(leaves).toEqual([
			["function big() {", 0, 2],
			["function one() {", 2, 5],
			["function two() {", 5, 9],
		]);
		const up = [false, false, true, true, true, false, true, false, false];
		expect(upstreamRanges(up, 0, 9)).toEqual([[3, 5], [7, 7]]);
	});

	it("overlap counts only lines the old file blames to the copy commit, so the owner's own lines pass", () => {
		const d = mkdtempSync(join(tmpdir(), "prov-"));
		dirs.push(d);
		const git = (...a: string[]) => spawnSync("git", ["-C", d, ...a], { encoding: "utf8" });
		const lines = (tag: string) => Array.from({ length: 10 }, (_, i) => `const ${tag}${i} = compute("argument-${i}");`).join("\n");
		const upBody = lines("upstream");
		const wpBody = lines("wolfpack");
		const commit = (m: string) => git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", m);
		mkdirSync(join(d, "docs/provenance"), { recursive: true });
		mkdirSync(join(d, "a"));
		mkdirSync(join(d, "root"));
		writeFileSync(join(d, "docs/provenance/learnharness.md"), DOC);
		writeFileSync(join(d, "a/one.ts"), `${upBody}\n`);
		git("init", "-q");
		git("add", ".");
		commit("copy");
		const copy = git("rev-parse", "HEAD").stdout.trim();
		writeFileSync(join(d, "a/one.ts"), `${upBody}\n${wpBody}\n`);
		git("add", ".");
		commit("owner edit");
		const base = git("rev-parse", "HEAD").stdout.trim();
		writeFileSync(join(d, "root/copy.ts"), `import x from "y";\n${upBody}\n`);
		writeFileSync(join(d, "root/own.ts"), `${wpBody}\n`);
		writeFileSync(join(d, "root/fresh.ts"), "export const small = 1;\n");
		const r = spawnSync("node", [script, "overlap", "--repo", d, "--base", base, "--copy-commit", copy, "--json", "root"], { encoding: "utf8" });
		expect(r.status).toBe(1);
		expect(JSON.parse(r.stdout).map((f: { file: string; shared: number; sharedUpstream: number }) => [f.file, f.shared, f.sharedUpstream])).toEqual([["root/copy.ts", 10, 10]]);
	});
});
