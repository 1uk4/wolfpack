import { PackWolfSchema } from "@wolfpack/protocol";
import { describe, expect, it } from "vitest";
import { CHANGE_RULES, UNCLASSIFIED_WOLF_KEYS } from "./pack-changes.js";

describe("CHANGE_RULES", () => {
  it("has a rule for every key of a pack wolf, so a new key is classified on purpose and never falls through", () => {
    const covered = new Set([...CHANGE_RULES.map((r) => r.key), ...UNCLASSIFIED_WOLF_KEYS, "tiers"]);
    for (const key of Object.keys(PackWolfSchema.shape)) expect(covered.has(key), key).toBe(true);
  });
});
