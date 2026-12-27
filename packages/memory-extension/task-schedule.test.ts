import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "@wolfpack/engine";
import createTasksExtension from "./unified-tasks.js";

// task_schedule keeps its arguments (scheduledFor local "YYYY-MM-DD HH:MM", durationMinutes) and sends
// `schedule {at, minutes}` with `at` as ISO 8601 with the machine zone's offset; a zone-less ISO value is refused.
let patches: Record<string, unknown>[];
let stored: number | undefined; // the duration the hub already holds for the item
let den: string;
let ext: ReturnType<typeof createTasksExtension>;
let savedTz: string | undefined;
const run = async (args: Record<string, unknown>) =>
  (await ext.tools!.find((t) => t.name === "task_schedule")!.execute(args, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 } as never)) as any;

beforeEach(() => {
  savedTz = process.env.TZ;
  process.env.TZ = "Asia/Kolkata"; // +05:30, no daylight saving
  den = mkdtempSync(join(tmpdir(), "sched-"));
  patches = [];
  stored = undefined;
  vi.stubEnv("PI_SUBAGENT_AGENT", "");
  vi.stubEnv("WORK_ENDPOINT", "http://127.0.0.1:1");
  vi.stubEnv("WORK_TOKEN", "t");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method === "PATCH") patches.push(JSON.parse(String(init.body)));
    return new Response(
      JSON.stringify({
        item: {
          id: "work-demo-A1",
          title: "A",
          kind: "task",
          stage: "idea",
          domain: "demo",
          dependsOn: [],
          ...(stored === undefined ? {} : { durationMinutes: stored }),
        },
      }),
      { status: 200 },
    );
  });
  const engine = { call: vi.fn(), usage: { summarize: () => ({}) } } as unknown as Engine;
  ext = createTasksExtension(
    { engine: () => engine, kbRoots: { kbBase: join(den, "kbbase"), opsRoot: join(den, "ops"), denLocal: join(den, "kb") }, workLog: "fold" },
    { wolfDen: den, wolfName: "howler", domains: ["demo"], wolfConfig: {}, capabilities: { askCards: true } } as never,
  );
});
afterEach(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(den, { recursive: true, force: true });
});

describe("task_schedule", () => {
  it("reads the local time in the machine zone and sends schedule {at, minutes} with the offset", async () => {
    const r = await run({ id: "work-demo-A1", scheduledFor: "2026-11-01 09:00", durationMinutes: 30 });
    expect(r.isError).toBeUndefined();
    expect(patches).toEqual([{ schedule: { at: "2026-11-01T09:00:00+05:30", minutes: 30 } }]);
  });

  it("rejects a zone-less ISO value without calling the hub", async () => {
    const r = await run({ id: "work-demo-A1", scheduledFor: "2026-11-01T09:00:00" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("zone");
    expect(patches).toEqual([]);
  });

  it("rejects a calendar date that does not exist instead of rolling it over", async () => {
    const r = await run({ id: "work-demo-A1", scheduledFor: "2026-02-31 10:00" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("2026-02-31 10:00");
    expect(r.content[0].text).toContain("not a real");
    expect(patches).toEqual([]);
  });

  it("rejects a time of day that does not exist", async () => {
    const r = await run({ id: "work-demo-A1", scheduledFor: "2026-03-01 25:00" });
    expect(r.isError).toBe(true);
    expect(patches).toEqual([]);
  });

  it("rescheduling without a duration keeps the stored one; 60 only when none is stored", async () => {
    stored = 45;
    await run({ id: "work-demo-A1", scheduledFor: "2026-11-01 09:00" });
    stored = undefined;
    await run({ id: "work-demo-A1", scheduledFor: "2026-11-01 09:00" });
    expect(patches).toEqual([{ schedule: { at: "2026-11-01T09:00:00+05:30", minutes: 45 } }, { schedule: { at: "2026-11-01T09:00:00+05:30", minutes: 60 } }]);
  });

  it("in a daylight-saving zone: before the change -05:00, after it -04:00, and a time in the skipped hour takes the offset after the change", async () => {
    process.env.TZ = "America/New_York";
    await run({ id: "work-demo-A1", scheduledFor: "2027-03-14 01:30", durationMinutes: 60 });
    await run({ id: "work-demo-A1", scheduledFor: "2027-03-14 02:30", durationMinutes: 60 }); // 02:00-03:00 does not exist
    await run({ id: "work-demo-A1", scheduledFor: "2027-03-14 10:00", durationMinutes: 60 });
    expect(patches.map((p) => (p.schedule as { at: string }).at)).toEqual([
      "2027-03-14T01:30:00-05:00",
      "2027-03-14T02:30:00-04:00",
      "2027-03-14T10:00:00-04:00",
    ]);
  });

  it("keeps an ISO value that carries its own zone", async () => {
    await run({ id: "work-demo-A1", scheduledFor: "2026-11-01T09:00:00-04:00" });
    expect(patches).toEqual([{ schedule: { at: "2026-11-01T09:00:00-04:00", minutes: 60 } }]);
  });
});
