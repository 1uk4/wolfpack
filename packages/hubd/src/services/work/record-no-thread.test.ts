import { expect, it } from "vitest";
import { appendRecordLines } from "./work-writes.js";

it("keeps every loop line that has no thread id (never dropped as a duplicate)", () => {
  const line = { at: "2026-12-24T02:00:00Z", src: "loops", kind: "loop-run", text: "skipped · 02:00 · busy", ids: [] };
  const one = appendRecordLines("## Record\n", "task", [line]);
  const two = appendRecordLines(one.body, "task", [line]);
  expect(two.added).toBe(1);
  expect(two.body.match(/skipped · 02:00 · busy/g)).toHaveLength(2);
});
