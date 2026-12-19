import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createUsageStore } from "./usage.js";

const M = { calls: 1, input: 2, output: 3, cacheRead: 4, cacheWrite: 5, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 };
const NOW = new Date("2026-12-02T03:04:05.000Z");

describe("usage day file bytes", () => {
  it("writes the exact day file, creating the directory, with no temp file left", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "usage-golden-")), "usage");
    const s = createUsageStore({ usageDir: dir });
    await s.post({ machine: "m1", day: "2026-12-01", rows: [{ wolf: "w", step: "chat", ...M }] }, NOW);
    expect(readdirSync(dir)).toEqual(["2026-12-01.json"]);
    expect(readFileSync(join(dir, "2026-12-01.json"), "utf8")).toBe(
      '{"v":1,"day":"2026-12-01","machines":{"m1":{"postedAt":"2026-12-02T03:04:05.000Z","rows":[{"day":"2026-12-01","machine":"m1","wolf":"w","step":"chat","calls":1,"input":2,"output":3,"cacheRead":4,"cacheWrite":5,"apiUsd":0,"notionalUsd":1.5,"otherUsd":0,"unpriced":0}]}}}',
    );
  });

  it("keeps another machine's entry of a hand-written legacy day file when posting, and lists it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-golden-"));
    const row = { day: "2026-12-01", machine: "old", wolf: "w", step: "chat", ...M };
    writeFileSync(join(dir, "2026-12-01.json"), JSON.stringify({ v: 1, day: "2026-12-01", machines: { old: { postedAt: "x", rows: [row] } } }));
    writeFileSync(join(dir, "notes.txt"), "ignored");
    const s = createUsageStore({ usageDir: dir });
    expect((await s.list({}, 10)).items).toEqual([row]);
    await s.post({ machine: "m1", day: "2026-12-01", rows: [] }, NOW);
    expect(readFileSync(join(dir, "2026-12-01.json"), "utf8")).toBe(
      `{"v":1,"day":"2026-12-01","machines":{"old":{"postedAt":"x","rows":[${JSON.stringify(row)}]},"m1":{"postedAt":"2026-12-02T03:04:05.000Z","rows":[]}}}`,
    );
  });

  it("sets a corrupt day file aside byte-for-byte under .corrupt-<ms> and refuses the post", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-golden-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "2026-12-01.json"), "{torn");
    const s = createUsageStore({ usageDir: dir });
    await expect(s.post({ machine: "m1", day: "2026-12-01", rows: [] }, NOW)).rejects.toThrow(/set aside/);
    expect(readdirSync(dir)).toEqual([`2026-12-01.json.corrupt-${NOW.getTime()}`]);
    expect(readFileSync(join(dir, `2026-12-01.json.corrupt-${NOW.getTime()}`), "utf8")).toBe("{torn");
  });
});
