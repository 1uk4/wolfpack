import { describe, expect, it } from "vitest";
import { parseVerdict } from "./classifier.js";
import { classifierModelFrom } from "./classifier-model.js";

const REQ = { model: "fast", system: "EDITED PROMPT", message: "Focus: alpha\nOwner: also fix ranger" };

describe("classifierModelFrom", () => {
  it("sends the editable prompt, the message and the focus, and returns a verdict the classifier parses", async () => {
    const seen: Array<{ system: string; prompt: string }> = [];
    const model = classifierModelFrom(async (o) => {
      seen.push({ system: o.system, prompt: o.prompt });
      return { verdict: "scope", title: "Fix ranger", body: "the ranger bug" };
    });
    const reply = await model(REQ);
    expect(seen).toEqual([{ system: "EDITED PROMPT", prompt: "Focus: alpha\nOwner: also fix ranger" }]);
    expect(parseVerdict(reply)).toEqual({ kind: "scope", title: "Fix ranger", body: "the ranger bug" });
  });

  it("maps a failed call to no verdict (stay), never a throw", async () => {
    const model = classifierModelFrom(async () => {
      throw new Error("schema mismatch");
    });
    expect(parseVerdict(await model(REQ))).toEqual({ kind: "stay" });
  });

  it("maps a call that outlives the timeout to no verdict and aborts it", async () => {
    let aborted = false;
    const model = classifierModelFrom(
      (o) =>
        new Promise((_res, rej) => {
          o.signal.addEventListener("abort", () => {
            aborted = true;
            rej(new Error("aborted"));
          });
        }),
      { timeoutMs: 20 },
    );
    expect(parseVerdict(await model(REQ))).toEqual({ kind: "stay" });
    expect(aborted).toBe(true);
  });
});
