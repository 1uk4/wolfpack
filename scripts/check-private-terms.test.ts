import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = resolve(__dirname, "check-private-terms.mjs");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function run(files: Record<string, string>, denylist: string | null, extra: string[] = []) {
	const d = mkdtempSync(join(tmpdir(), "cpt-test-"));
	dirs.push(d);
	for (const [f, c] of Object.entries(files)) writeFileSync(join(d, f), c);
	const args = [script, "--root", d, "--denylist", join(d, "deny.txt")];
	if (denylist !== null) writeFileSync(join(d, "deny.txt"), denylist);
	for (const f of Object.keys(files)) args.push("--file", f);
	const r = spawnSync("node", [...args, ...extra], { encoding: "utf8" });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("check-private-terms", () => {
	it("fails with file:line: match (label) on a hit and never prints the regex source", () => {
		const r = run({ "a.md": "fine\nsee box-77 here\n" }, "host\tbox-[0-9]{2}\n");
		expect(r.code).toBe(1);
		expect(r.out).toContain("a.md:2: box-77 (host)");
		expect(r.out).not.toContain("[0-9]");
	});

	it("skips a file matched by the rule's allow-glob but still flags others", () => {
		const r = run({ "ok.test.ts": "box-77\n", "bad.md": "box-77\n" }, "host\tbox-77\t*.test.ts\n");
		expect(r.code).toBe(1);
		expect(r.out).toContain("bad.md:1");
		expect(r.out).not.toContain("ok.test.ts");
	});

	it("matches case-insensitively only with the (?i) prefix", () => {
		const files = { "a.md": "Secret Name\n" };
		expect(run(files, "n\t(?i)secret name\n").code).toBe(1);
		expect(run(files, "n\tsecret name\n").code).toBe(0);
	});

	it("exits 0 with a notice when the denylist file is missing", () => {
		const r = run({ "a.md": "box-77\n" }, null);
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/no denylist/i);
	});
});
