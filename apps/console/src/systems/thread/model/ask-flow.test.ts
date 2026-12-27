/** Seam: src/systems/thread/model/ask-flow (the paged ask's pure rules: missing names, progress, button label, hint). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actionLabel, missingNames, progressPercent, missingHint, stepsKeyOf } from "./ask-flow.ts";

const card = {
  tool: "ask",
  paged: true,
  fields: [
    { id: "a", kind: "free-text", label: "A" },
    { id: "b", kind: "free-text", label: "B" },
    { id: "c", kind: "free-text", label: "C", optional: true },
    { id: "d", kind: "free-text", label: "D" },
  ],
  steps: [{ fields: ["a", "b"] }, { fields: ["c", "d"] }],
} as never;

describe("ask flow rules", () => {
  it("on a non-last page names only that page's unanswered required questions, on the last page the whole card", () => {
    assert.deepEqual(missingNames(card, { a: { value: "x" } }, 0), ["Q2"]);
    assert.deepEqual(missingNames(card, { a: { value: "x" } }, 1), ["Q2", "Q4"]);
  });

  it("reads progress as a rounded share of answered questions: none 0, all 100", () => {
    assert.equal(progressPercent(card, {}), 0);
    assert.equal(progressPercent(card, { a: { value: "x" } }), 25);
    assert.equal(progressPercent(card, { a: { value: "x" }, b: { value: "y" }, c: { value: "" }, d: { value: "z" } }), 75);
  });

  it("keys the pages by their question ids, as wolfd does, so a revised card is refused with a 409", () => {
    assert.equal(stepsKeyOf(card), "a,b|c,d");
    assert.equal(
      stepsKeyOf({
        tool: "ask",
        fields: [
          { id: "x", kind: "free-text", label: "X" },
          { id: "y", kind: "free-text", label: "Y" },
        ],
      } as never),
      "x,y",
    );
  });

  it("labels the action Next before the last page and Submit on it, and the hint lists what is missing", () => {
    assert.equal(actionLabel(0, 2), "Next");
    assert.equal(actionLabel(1, 2), "Submit");
    assert.equal(missingHint(["Q8", "Q10"]), "Answer to continue: Q8, Q10");
    assert.equal(missingHint(["Q8", "Q10"], true), "Q8 and Q10 aren't answered");
  });
});
