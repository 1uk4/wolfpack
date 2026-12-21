import { describe, expect, it } from "vitest";
// @ts-expect-error plain mjs
import { decide, isMergeSubject, parseFlakes } from "./merge-green.mjs";

const rules = [{ label: "secret", re: /zebra-host/ }];
const base = { checks: [{ name: "ci", state: "SUCCESS" }], base: "work/x", texts: ["fine"], rules, flakes: ["flaky"] };

describe("merge-green decide", () => {
	it("merges a green PR into a working branch", () => expect(decide(base).action).toBe("merge"));
	it("refuses on a red CI", () => {
		const d = decide({ ...base, checks: [{ name: "ci", state: "FAILURE" }] });
		expect(d.action).toBe("refuse");
		expect(d.reason).toContain("ci:FAILURE");
	});
	it("refuses on a private term in any text, without printing the term", () => {
		const d = decide({ ...base, texts: ["a", "uses zebra-host"] });
		expect(d.action).toBe("refuse");
		expect(d.reason).not.toContain("zebra-host");
	});
	it("refuses a PR whose base is the release branch", () => expect(decide({ ...base, base: "stable" }).action).toBe("refuse"));
	it("reruns a known flake once, then refuses", () => {
		const checks = [{ name: "flaky", state: "FAILURE" }];
		expect(decide({ ...base, checks })).toEqual({ action: "rerun", names: ["flaky"] });
		expect(decide({ ...base, checks, rerun: ["flaky"] }).action).toBe("refuse");
	});
	it("waits while checks are pending", () => expect(decide({ ...base, checks: [{ name: "ci", state: "IN_PROGRESS" }] }).action).toBe("wait"));
});

describe("merge subjects and flake list", () => {
	it("accepts merge subjects naming any working branch", () => {
		expect(isMergeSubject("Merge branch 'wolf/abc' into feat/x")).toBe(true);
		expect(isMergeSubject("Merge remote-tracking branch 'origin/wolf/abc'")).toBe(true);
		expect(isMergeSubject("Merge things")).toBe(false);
	});
	it("parses names and skips comments", () => expect(parseFlakes("# c\na\n\n b \n")).toEqual(["a", "b"]));
});

describe("merge-green expect-base", () => {
	it("refuses a PR whose base differs from the expected target", () => {
		const d = decide({ ...base, base: "work/y", expectBase: "work/x" });
		expect(d.action).toBe("refuse");
		expect(d.reason).toContain("expected work/x");
		expect(decide({ ...base, expectBase: "work/x" }).action).toBe("merge");
	});
});
