/** The loop attention store keeps every loop's entry when several runs finish together. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createLoopAttentionStore } from "./loop-attention.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const a = (n: string) => ({ runId: `r-${n}`, text: `need ${n}`, at: "2026-12-24T02:00:00Z" });
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "loop-attn-"));
  tmp.push(d);
  return d;
};

it("keeps both entries when two loops raise at the same time, in memory and after a re-open", async () => {
  const d = dir();
  const s = createLoopAttentionStore(d);
  await Promise.all([s.raise("work-x-A", a("A")), s.raise("work-x-B", a("B"))]);
  expect(
    s
      .list()
      .map((r) => r.workId)
      .sort(),
  ).toEqual(["work-x-A", "work-x-B"]);
  expect(
    createLoopAttentionStore(d)
      .list()
      .map((r) => r.workId)
      .sort(),
  ).toEqual(["work-x-A", "work-x-B"]);
});

it("clearing one loop while another raises leaves only the raised one, and reports the clear", async () => {
  const d = dir();
  const s = createLoopAttentionStore(d);
  await s.raise("work-x-A", a("A"));
  const [cleared] = await Promise.all([s.clear("work-x-A"), s.raise("work-x-B", a("B"))]);
  expect(cleared).toBe(true);
  expect(s.list().map((r) => r.workId)).toEqual(["work-x-B"]);
  expect(await s.clear("work-x-A")).toBe(false);
});
