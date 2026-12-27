import { describe, expect, it } from "vitest";
import { EMBEDDING_THRESHOLDS, TEXT_THRESHOLDS, bodySimilarity, matchLabel } from "./index.js";

describe("match", () => {
  it("bodySimilarity: identical text is 1, disjoint is 0", () => {
    expect(bodySimilarity("A b C d", "a B c D")).toBe(1);
    expect(bodySimilarity("a b c d", "e f g h")).toBe(0);
  });
  it("matchLabel: no match is new; score and body bars give duplicate, update, new", () => {
    const t = EMBEDDING_THRESHOLDS;
    expect(matchLabel(undefined, t)).toBe("new");
    expect(matchLabel({ score: 0.95, bodySimilarity: 0.9 }, t)).toBe("duplicate");
    expect(matchLabel({ score: 0.95, bodySimilarity: 0.5 }, t)).toBe("update");
    expect(matchLabel({ score: 0.5, bodySimilarity: 0.1 }, t)).toBe("new");
    expect(matchLabel({ score: 0.5, bodySimilarity: 0.1 }, TEXT_THRESHOLDS)).toBe("update");
  });
});
