import { describe, expect, it } from "vitest";
import { endOfFeatureText, mergeTarget } from "./end-of-feature.js";

describe("mergeTarget", () => {
	it("is the branch-base ref when set, else the branch the thread was cut from", () => {
		expect(mergeTarget({ baseRef: "release-x", workspaceBase: "origin/home" })).toBe("release-x");
		expect(mergeTarget({ workspaceBase: "home" })).toBe("home");
		expect(mergeTarget({})).toBeUndefined();
	});
	it("the close-out turn names the target for the PR base, --expect-base and the report", () => {
		const t = endOfFeatureText("work-d-F", "tgt", "feat/f");
		expect(t).toContain("--base tgt");
		expect(t).toContain("--expect-base tgt");
		expect(t).toContain("Merged #<n> into tgt");
	});
});
