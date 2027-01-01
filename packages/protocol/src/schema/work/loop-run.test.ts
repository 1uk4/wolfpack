import { describe, expect, it } from "vitest";
import { LoopRunResultBodySchema, LoopRunSchema, WolfLoopRunResponseSchema } from "./loop-run.js";

describe("loop run model fields", () => {
  const shapes = [
    [LoopRunSchema, { runId: "r1", wolf: "howler", status: "ok" }],
    [LoopRunResultBodySchema, { status: "ok", summary: "done" }],
    [WolfLoopRunResponseSchema, { status: "started", threadId: "t1" }],
  ] as const;

  it("a run, a result and a started reply parse with and without the model that ran and the pick it fell back from", () => {
    const models = { model: { provider: "acme", id: "large-1" }, fallbackFrom: { provider: "acme", id: "small-1" } };
    for (const [schema, base] of shapes) {
      expect(schema.parse(base)).toEqual(base);
      expect(schema.parse({ ...base, ...models })).toEqual({ ...base, ...models });
    }
  });
});
