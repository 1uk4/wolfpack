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
    expect(c.lostNames).toEqual(["Quell"]);
    expect(c.lostDoubt.map((d) => d.phrase)).toEqual(["likely", "reported"]);
  });
});

describe("proseOf", () => {
  it("joins the text of a structured output and leaves out ids and source refs", () => {
    expect(proseOf({ lines: [{ kind: "finding", text: "Valve sticks.", from: ["o1"] }] })).toBe("Valve sticks.");
  });
});
