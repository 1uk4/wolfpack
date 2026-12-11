import { describe, expect, it } from "vitest";
import { FIXTURE_WORK } from "./fixture.js";
import { MockConsoleClient, type ConsoleClient } from "./index.js";
import { parseThreadEvent, WorkListResponseSchema, WorkRecordResponseSchema } from "@wolfpack/protocol";
import { collect, homeThread, runBehaviours } from "./behaviours.js";

const make = (): ConsoleClient => new MockConsoleClient({ delayMs: 1 });

runBehaviours("mock", make);

describe("MockConsoleClient ↔ @wolfpack/protocol", () => {
  it("every event of a scripted turn validates as a known protocol event", async () => {
    const c = make();
    const id = await homeThread(c);
    await c.submit(id, "hi");
    const events = await collect(c.watch(id));
    expect(events.length).toBeGreaterThan(2);
    for (const e of events) {
      const parsed = parseThreadEvent(e);
      expect(parsed.kind).toBe("event");
      expect(e.actor).toEqual({ id: "howler", kind: "wolf" });
    }
  });
});

describe("MockConsoleClient work fixtures ↔ protocol schemas", () => {
  it("listWork and getWorkRecord answer schema-valid fixtures", async () => {
    const c = new MockConsoleClient({ delayMs: 1 });
    const list = await c.listWork!("howler", { domain: "wolfpack" });
    expect(WorkListResponseSchema.parse(list)).toEqual(list);
    expect(list.items.map((i) => i.id)).not.toContain("work-wolfpack-old0001"); // graduated: hidden by default
    expect((await c.listWork!("howler", { domain: "wolfpack", graduated: true })).items.map((i) => i.id)).toContain("work-wolfpack-old0001");
    expect((await c.listWork!("howler", { domain: "nope" })).items).toEqual([]);
    const rec = await c.getWorkRecord!("howler", "work-wolfpack-feat001");
    expect(WorkRecordResponseSchema.parse(rec)).toEqual(rec);
    expect(rec.children).toHaveLength(2);
    await expect(c.getWorkRecord!("howler", "work-wolfpack-zzzzzzz")).rejects.toThrow();
  });
});

describe("MockConsoleClient claimWork (start semantics, as the hub)", () => {
  it("starts a ready unit, refuses a feature and a unit in plan or a non-kb stage", async () => {
    const m = new MockConsoleClient({ delayMs: 1 });
    const feat = FIXTURE_WORK.find((w) => w.id === "work-wolfpack-feat001")!;
    const task = FIXTURE_WORK.find((w) => w.id === "work-wolfpack-task002")!;
    const saved = task.stage;
    try {
      await expect(m.claimWork(feat.id)).rejects.toMatchObject({ code: "invalid_request" }); // a feature is never started
      task.stage = "build"; // not a kb stage
      await expect(m.claimWork(task.id)).rejects.toMatchObject({ code: "invalid_request" });
      task.stage = "plan";
      await expect(m.claimWork(task.id)).rejects.toMatchObject({ code: "invalid_request" });
      task.stage = "approved";
      await expect(m.claimWork(task.id)).rejects.toMatchObject({ code: "forbidden" }); // howler's item, mock-wolf starting: the reassign gate
      m.claimActor = { id: "howler", kind: "wolf" };
      const r = await m.claimWork(task.id);
      expect(r.item.stage).toBe("in_build");
      expect(r.item.boundBy ?? null).toBeNull(); // no hold
    } finally {
      task.stage = saved;
    }
  });
});
