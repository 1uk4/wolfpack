import { describe, expect, it } from "vitest";
import { checkText, proseOf } from "./checks.js";

describe("checkText", () => {
  it("reports the numbers, paths, names and doubt an output lost, and keeps quiet about what it kept", () => {
    const c = checkText(
      "[o1] The drain in src/pump/valve.ts likely stalls after 45 seconds. Mara Quell reported it; `openValve` is not tested.",
      "The drain in src/pump/valve.ts stalls. `openValve` is not tested.",
    );
    expect(c.lostNumbers).toEqual(["45"]);
    expect(c.lostPaths).toEqual([]);
    expect(c.lostNames).toEqual(["Mara Quell"]);
    expect(c.lostDoubt.map((d) => d.phrases)).toEqual([["likely"], ["reported"]]);
  });

  it("does not count a lost token as kept because a longer one contains it", () => {
    const c = checkText("The CI job waits 45 seconds.", "The specific job waits 145 seconds.");
    expect(c.lostNumbers).toEqual(["45"]);
    expect(c.lostNames).toEqual(["CI"]);
  });

  it("names the claim that lost its hedge even when the hedge count is unchanged, and accepts another hedge word", () => {
    const c = checkText(
      "The valve probably sticks in cold weather. The gauge reads correctly. The seal is likely worn.",
      "The valve sticks in cold weather. The gauge might read correctly. The seal is probably worn.",
    );
    expect(c.lostDoubt).toEqual([{ sentence: "The valve probably sticks in cold weather.", phrases: ["probably"], now: "The valve sticks in cold weather." }]);
  });
});

describe("checkText (fragments and stamps)", () => {
  it("does not let a heading stand in for the sentence that kept the doubt", () => {
    const c = checkText("The valve likely sticks in cold weather.", "Valve\nThe valve likely sticks in cold weather.");
    expect(c.lostDoubt).toEqual([]);
  });

  it("does not report a clock stamp as a lost number", () => {
    expect(checkText("14:05 The drain waits 45 seconds.", "The drain waits.").lostNumbers).toEqual(["45"]);
  });
});

describe("proseOf", () => {
  it("joins the text of a structured output and leaves out ids and source refs", () => {
    expect(proseOf({ lines: [{ kind: "finding", text: "Valve sticks.", from: ["o1"] }] })).toBe("Valve sticks.");
  });
});
