import { describe, expect, it } from "vitest";
import { manifestProtectedTags, selectPrunable } from "./prune-main-releases.mjs";

const pre = (tag: string) => ({ tag, isPrerelease: true });

describe("selectPrunable", () => {
  it("keeps the newest 3 main pre-releases per component, ordering numerically", () => {
    const rel = [1, 2, 3, 4, 10].map((n) => pre(`hubd/v0.1.2-main.${n}`));
    rel.push(pre("hubd/v0.1.1-main.99"), pre("console/v0.1.0-main.1"));
    expect(selectPrunable(rel)).toEqual(["hubd/v0.1.1-main.99", "hubd/v0.1.2-main.1", "hubd/v0.1.2-main.2"]);
  });

  it("prunes per component against that component's own top version", () => {
    const rel = [1, 2, 3, 4].map((n) => pre(`hubd/v0.5.0-main.${n}`));
    rel.push(...[1, 2, 3, 4].map((n) => pre(`console/v0.9.1-main.${n}`)), pre("console/v0.9.0-main.7"));
    expect(selectPrunable(rel)).toEqual(["console/v0.9.0-main.7", "console/v0.9.1-main.1", "hubd/v0.5.0-main.1"]);
  });

  it("never selects stable, non-prerelease or manifest-referenced tags", () => {
    const rel = [1, 2, 3, 4, 5].map((n) => pre(`wolfd/v0.2.0-main.${n}`));
    rel.push(
      { tag: "wolfd/v0.1.0", isPrerelease: true },
      { tag: "wolfd/v0.0.9-main.1", isPrerelease: false },
      { tag: "wolfd/v0.0.8-main.1", isPrerelease: false },
    );
    expect(selectPrunable(rel, { protectedTags: ["wolfd/v0.2.0-main.1"] })).toEqual(["wolfd/v0.2.0-main.2"]);
  });
});

describe("manifestProtectedTags", () => {
  const ok = { sha: "abc", components: { hubd: { tag: "hubd/v0.1.0-main.2" } } };
  it("returns the referenced tags", () => {
    expect(manifestProtectedTags(ok)).toEqual(["hubd/v0.1.0-main.2"]);
  });
  it("throws on a manifest with no, empty or tagless components", () => {
    expect(() => manifestProtectedTags({})).toThrow(/no components/);
    expect(() => manifestProtectedTags({ components: {} })).toThrow(/no components/);
    expect(() => manifestProtectedTags({ components: { hubd: {} } })).toThrow(/without a tag/);
    expect(() => manifestProtectedTags({ components: { hubd: { tag: 3 } } })).toThrow(/without a tag/);
  });
  it("checks the manifest sha against EXPECTED_SHA only when both exist", () => {
    expect(() => manifestProtectedTags(ok, { EXPECTED_SHA: "def" })).toThrow(/EXPECTED_SHA/);
    expect(manifestProtectedTags(ok, { EXPECTED_SHA: "abc" })).toEqual(["hubd/v0.1.0-main.2"]);
    expect(manifestProtectedTags(ok, {})).toEqual(["hubd/v0.1.0-main.2"]);
    expect(manifestProtectedTags({ components: ok.components }, { EXPECTED_SHA: "def" })).toEqual(["hubd/v0.1.0-main.2"]);
  });
});

describe("selectPrunable maxDeletes", () => {
  it("caps the deletes at maxDeletes, taking the oldest version first", () => {
    const rel = [1, 2, 3, 4, 5, 6].map((n) => pre(`hubd/v0.1.0-main.${n}`));
    rel.push(...[1, 2, 3, 4].map((n) => pre(`hubd/v0.2.0-main.${n}`)));
    expect(selectPrunable(rel, { maxDeletes: 3 })).toEqual(["hubd/v0.1.0-main.1", "hubd/v0.1.0-main.2", "hubd/v0.1.0-main.3"]);
  });
});
