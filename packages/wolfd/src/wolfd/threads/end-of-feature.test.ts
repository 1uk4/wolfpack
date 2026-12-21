import { describe, expect, it } from "vitest";
import { mergeTarget } from "./end-of-feature.js";

describe("mergeTarget", () => {
	it("is the branch-base ref when set, else the branch the thread was cut from, without a leading origin/", () => {
		expect(mergeTarget({ baseRef: "release-x", workspaceBase: "origin/release-x" })).toBe("release-x");
		expect(mergeTarget({ workspaceBase: "origin/release-x" })).toBe("release-x");
		expect(mergeTarget({ workspaceBase: "home" })).toBe("home");
		expect(mergeTarget({})).toBeUndefined();
	});
});
