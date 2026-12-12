import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { parseExcludeList, publicExportFiles } from "./public-export.mjs";

const repo = resolve(__dirname, "..");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("public export file list", () => {
	it("drops directories, exact files and globs from the tracked files, and ignores comments", () => {
		const d = mkdtempSync(join(tmpdir(), "pe-test-"));
		dirs.push(d);
		const files = ["keep.md", "a/keep.ts", "private-dir/x/y.sh", "private-dir.md", "deploy/hidden/serve.sh", "deploy/kept/build.mjs", "notes/one.local.md", "top.local.md"];
		for (const f of files) {
			mkdirSync(join(d, f, ".."), { recursive: true });
			writeFileSync(join(d, f), "x");
		}
		execFileSync("git", ["init", "-q"], { cwd: d });
		execFileSync("git", ["add", "-A"], { cwd: d });
		const patterns = parseExcludeList("# comment\n\nprivate-dir/\ndeploy/hidden/\n*.local.md\n");
		expect(publicExportFiles(d, patterns).sort()).toEqual(["a/keep.ts", "deploy/kept/build.mjs", "keep.md", "private-dir.md"]);
	});

	it("rejects a !negation line instead of silently ignoring it", () => {
		expect(() => parseExcludeList("private-dir/\n!private-dir/keep.md\n")).toThrow(/negation/);
	});
});

describe("this repo's public export", () => {
	// The single exemption: ci.yml guards its private tracer step with hashFiles(...), so the step is skipped when the path is absent.
	const allowed = new Set([".github/workflows/ci.yml"]);

	it("has no surviving file that mentions an excluded path", () => {
		const patterns: string[] = parseExcludeList(readFileSync(join(repo, "public-export.exclude"), "utf8"));
		const needles = patterns.filter((p) => !p.includes("*") && p !== "public-export.exclude");
		const leaks: string[] = [];
		for (const f of publicExportFiles(repo, patterns) as string[]) {
			if (allowed.has(f)) continue;
			let text: string;
			try {
				text = readFileSync(join(repo, f), "utf8");
			} catch {
				continue; // deleted in the working tree
			}
			for (const n of needles) if (text.includes(n)) leaks.push(`${f} mentions ${n}`);
		}
		expect(leaks).toEqual([]);
	});

	it("keeps nothing under an excluded directory", () => {
		const patterns: string[] = parseExcludeList(readFileSync(join(repo, "public-export.exclude"), "utf8"));
		const kept: string[] = publicExportFiles(repo);
		const dirs = patterns.filter((p) => p.endsWith("/"));
		expect(dirs.length).toBeGreaterThan(0);
		expect(kept.filter((f) => dirs.some((d) => f.startsWith(d)))).toEqual([]);
	});

	it("keeps the release build inputs out of the exclude list", () => {
		const kept: string[] = publicExportFiles(repo);
		for (const f of ["deploy/release/Dockerfile", "deploy/release/deploy-release.sh", "deploy/hubd/build-bundle.mjs", "deploy/workerd/build-bundle.mjs"]) expect(kept).toContain(f);
	});
});
