import { describe, it, expect } from "vitest";
import { tidyRecord } from "./record-tidy.js";

const BODY = [
  "## Record",
  "",
  "### Changes",
  "",
  "- 09:00 [alpha·Changes] Added the cache layer to the read path with a long explanation <!-- src:o1 -->",
  "- 09:10 [alpha·Changes] Added the cache layer to the read path, with a long explanation again <!-- src:o2,distilled:t1 -->",
  "- 09:20 [alpha·Changes] Wired the cache into reads <!-- src:o3 -->",
].join("\n");

const run = (reply: unknown, body = BODY) =>
  tidyRecord({ itemId: "it", title: "Cache", body, src: "alpha", now: () => new Date("2026-11-09T11:00:00Z"), engine: { call: async () => reply } as never });

describe("tidyRecord", () => {
  it("merges duplicates and keeps the union of observation ids and distilled markers", async () => {
    const r = await run({
      lines: [
        { group: "Changes", text: "Added the cache layer to the read path", from: ["l1", "l2"] },
        { group: "Changes", text: "Wired the cache into reads", from: ["l3"] },
      ],
    });
    expect(r).toMatchObject({ status: "tidied" });
    const record = (r as { record: string }).record;
    expect(record).toContain("- 11:00 [alpha·change] Added the cache layer to the read path <!-- src:o1,o2,distilled:t1,final-pass:it -->");
    expect(record).toContain("Wired the cache into reads <!-- src:o3 -->");
  });

  it("leaves the original when an answer drops a line's observation id", async () => {
    const r = await run({ lines: [{ group: "Changes", text: "Added the cache layer to the read path", from: ["l1", "l2"] }] });
    expect(r).toMatchObject({ status: "unchanged", reason: "lost-id" });
  });

  it("leaves the original when the answer is not shorter", async () => {
    const long = "x".repeat(200);
    const r = await run({
      lines: [
        { group: "Changes", text: long, from: ["l1"] },
        { group: "Changes", text: long, from: ["l2"] },
        { group: "Changes", text: long, from: ["l3"] },
      ],
    });
    expect(r).toMatchObject({ status: "unchanged", reason: "not-shorter" });
  });

  it("lets a cost-cap refusal through instead of reporting a failed model call, while any other failure is model-failed", async () => {
    const capped = Object.assign(new Error("over the cap"), { code: "cost_cap_exceeded" });
    const throwing = (e: Error) =>
      tidyRecord({
        itemId: "it",
        title: "Cache",
        body: BODY,
        src: "alpha",
        engine: {
          call: async () => {
            throw e;
          },
        } as never,
      });
    await expect(throwing(capped)).rejects.toMatchObject({ code: "cost_cap_exceeded" });
    expect(await throwing(new Error("socket hang up"))).toMatchObject({ status: "unchanged", reason: "model-failed" });
  });

  it("makes no model call when the Record already carries the item's marker", async () => {
    const r = await run(new Error("must not be called"), BODY.replace("src:o3", "src:o3,final-pass:it"));
    expect(r).toEqual({ status: "already" });
  });
});
