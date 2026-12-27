import { describe, expect, it } from "vitest";
import { mergeTarget, selfMerges, endOfFeatureText } from "./end-of-feature.js";

describe("mergeTarget", () => {
  it("is the branch-base ref when set, else the branch the thread was cut from, without a leading origin/", () => {
    expect(mergeTarget({ baseRef: "release-x", workspaceBase: "origin/release-x" })).toBe("release-x");
    expect(mergeTarget({ workspaceBase: "origin/release-x" })).toBe("release-x");
    expect(mergeTarget({ workspaceBase: "home" })).toBe("home");
    expect(mergeTarget({})).toBeUndefined();
  });
});

describe("close-out per autonomy level", () => {
  it("only hands-off merges its own PR; ask and auto-ship leave the merge to the owner", () => {
    expect(selfMerges("hands-off")).toBe(true);
    expect(selfMerges("auto-ship")).toBe(false);
    expect(selfMerges("ask")).toBe(false);
  });

  it("the turn text follows the level: hands-off differs from the owner-merge text, ask and auto-ship share it", () => {
    const text = (l: "ask" | "auto-ship" | "hands-off") => endOfFeatureText("work-x-1", "rel", "feat/a", l);
    expect(text("ask")).toBe(text("auto-ship"));
    expect(text("hands-off")).not.toBe(text("ask"));
    expect(text("hands-off")).toContain("--expect-base rel");
    expect(text("ask")).not.toContain("merge-green");
  });
});
