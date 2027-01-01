import { describe, expect, it } from "vitest";
import { EventsQuerySchema, V1EventSchema, V1_EVENT_SCHEMAS, V1_EVENT_TYPES, eventVisibleToScope, matchesEventFilter } from "./events.js";

// One hand-written sample per wire type (06 §4), independent of the schemas.
const DATA: Record<string, unknown> = {
  "work.created": { itemId: "a", revision: "r1" },
  "work.updated": { itemId: "a", revision: "r2" },
  "work.stage-changed": { itemId: "a", from: "ready", to: "doing" },
  "work.assigned": { itemId: "a", assignee: "wolf-a" },
  "work.record-appended": { itemId: "a", entryId: "e1" },
  "work.graduation-requested": { itemId: "a", requestId: "q", previewId: "p1" },
  "work.graduation-updated": { itemId: "a", status: "preview_ready" },
  "work.graduated": { itemId: "a", date: "2026-12-03", contributionIds: ["t1", "t2"] },
  "work.done": { itemId: "a", stage: "shipped" },
  "work.archived": { itemId: "a" },
  "work.deleted": { itemId: "a" },
  "loop.run.started": { workId: "a", run: { runId: "r", wolf: "w", status: "running" } },
  "loop.run.waiting": { workId: "a", run: { runId: "r", wolf: "w", status: "waiting", reason: "busy" } },
  "loop.run.finished": { workId: "a", run: { runId: "r", wolf: "w", status: "ok", summary: "done" } },
  "request.created": { requestId: "q", itemId: "a", kind: "archive" },
  "request.decided": { requestId: "q", itemId: "a", kind: "archive", decision: "approved" },
  "thread.opened": { threadId: "t", wolf: "wolf-a" },
  "thread.focus-changed": { threadId: "t", workspace: "wolfpack", itemId: "a" },
  "thread.closed": { threadId: "t" },
  "thread.changed": { wolf: "wolf-a", threadId: "t", kind: "message" },
  "thread.card-raised": { threadId: "t", cardId: "c" },
  "thread.card-answered": { threadId: "t", cardId: "c" },
  "thread.child-updated": { threadId: "t", childId: "c", change: "spawned" },
  "presence.load": { machine: "m", load: { cores: 4, cpuPct: 10, memPct: 20, memUsedMb: 1, memTotalMb: 2 }, at: 1 },
  "presence.changed": { subject: "console-1", kind: "device", online: true, focus: { workspace: "wolfpack", itemId: "a" } },
  "pack.revision": { revision: 4, previous: 3 },
  "pack.skills-changed": { id: "notes", revision: 2, deleted: false },
  "machine.online": { machineId: "m" },
  "machine.offline": { machineId: "m", lastSeenAt: "2026-12-01T09:59:00.000Z" },
  "wolf.state-changed": { wolf: "wolf-a", machineId: "m", state: "offline" },
  "workspace.shape-changed": { workspace: "wolfpack", revision: 4, previous: 3 },
  "workspace.instructions-changed": { workspace: "wolfpack", name: "testing", revision: 2, deleted: false },
  "kb.committed": { domain: "wolfpack", commit: "abc" },
  "kb.curated": { domain: "wolfpack" },
  "kb.entry-managed": {
    domain: "wolfpack",
    entryId: "kb-wolfpack-aaaaaaa",
    action: "retire",
    actor: "operator:boss",
    revision: "retired/kb-wolfpack-aaaaaaa.md",
  },
  "update.state-changed": { state: "ready" },
  "usage.budget-warning": { wolf: "wolf-a", mode: "soft", percent: 80, perDay: 5, spentUsd: 4.1, day: "2026-12-01" },
  "usage.summary": { day: "2026-12-01", machine: "m", wolf: "wolf-a", rows: 12 },
  "activity.recorded": { recordId: "r1", verb: "curate-done", workspace: "acme" },
  "graph.changed": { kinds: ["machine", "workspace"], revision: 4 },
  "needs-you.changed": {},
  "message.changed": { messageId: "msg-1", status: "pending" },
  "stream.resync": {},
};
const ev = (type: string) => ({ id: "1", type, at: "2026-12-01T10:00:00Z", actor: { kind: "owner", id: "o" }, data: DATA[type] });

describe("v1 event envelope", () => {
  it("covers every 06 §4 type and none of the removed ones", () => {
    expect([...V1_EVENT_TYPES].sort()).toEqual(Object.keys(DATA).sort());
    expect(V1_EVENT_TYPES as string[]).not.toContain("work.bound");
    expect(V1_EVENT_TYPES as string[]).not.toContain("work.unbound");
  });

  it("parses every wire event against exactly one schema", () => {
    for (const type of Object.keys(DATA)) {
      const hits = V1_EVENT_TYPES.filter((t) => V1_EVENT_SCHEMAS[t].safeParse(ev(type)).success);
      expect(hits).toEqual([type]);
      expect(V1EventSchema.safeParse(ev(type)).success).toBe(true);
    }
  });

  it("rejects bound events and unknown fields", () => {
    expect(V1EventSchema.safeParse({ ...ev("work.created"), type: "work.bound" }).success).toBe(false);
    expect(V1EventSchema.safeParse({ ...ev("work.created"), extra: 1 }).success).toBe(false);
    expect(V1EventSchema.safeParse({ ...ev("work.created"), data: { itemId: "a", revision: "r", x: 1 } }).success).toBe(false);
  });
});

describe("work and request payloads (F7-7)", () => {
  const ok = (type: string, data: unknown) => V1EventSchema.safeParse({ ...ev(type), data }).success;
  it("graduation carries request and preview, graduated carries the date and contribution ids", () => {
    expect(ok("work.graduation-requested", { itemId: "a", requestId: "q" })).toBe(false); // previewId required
    expect(ok("work.graduated", { itemId: "a", date: "2026-12-03", contributionIds: [] })).toBe(true);
    expect(ok("work.graduated", { itemId: "a", date: "3 Dec", contributionIds: [] })).toBe(false); // ISO day
    expect(ok("work.graduated", { itemId: "a" })).toBe(false);
  });
  it("requests name their item and kind, and a decision is approved or rejected", () => {
    expect(ok("request.created", { requestId: "q" })).toBe(false);
    expect(ok("request.decided", { requestId: "q", itemId: "a", kind: "graduate", decision: "superseded" })).toBe(false);
  });
});

describe("pack, machine, presence and wolf payloads", () => {
  const ok = (type: string, data: unknown) => V1EventSchema.safeParse({ ...ev(type), data }).success;
  it("accepts the nullable forms and rejects loose shapes", () => {
    expect(ok("pack.revision", { revision: 1, previous: null })).toBe(true);
    expect(ok("pack.revision", { revision: "p1" })).toBe(false);
    expect(ok("machine.offline", { machineId: "m", lastSeenAt: null })).toBe(true);
    expect(ok("machine.offline", { machineId: "m" })).toBe(false);
    expect(ok("wolf.state-changed", { wolf: "w", machineId: null, state: "unknown" })).toBe(true);
    expect(ok("wolf.state-changed", { wolf: "w", machineId: "m", state: "idle" })).toBe(false);
    expect(ok("presence.changed", { subject: "m", kind: "machine", online: false, focus: null })).toBe(true);
    expect(ok("presence.load", { machine: "m", load: { cores: 4, cpuPct: 140, memPct: 20, memUsedMb: 1, memTotalMb: 2 }, at: 1 })).toBe(false);
    expect(ok("presence.changed", { subject: "m", kind: "console", online: false, focus: null })).toBe(false);
    expect(ok("presence.changed", { subject: "m", kind: "wolf", online: true, focus: { workspace: "w" } })).toBe(false);
  });
});

describe("workspace event payloads", () => {
  const ok = (data: unknown) => V1EventSchema.safeParse({ ...ev("workspace.shape-changed"), data }).success;
  it("accept a first revision and refuse missing, negative, non-integer and extra fields", () => {
    expect(ok({ workspace: "alpha", revision: 1, previous: null })).toBe(true);
    expect(ok({ workspace: "alpha" })).toBe(false);
    expect(ok({ workspace: "alpha", revision: -1, previous: null })).toBe(false);
    expect(ok({ workspace: "alpha", revision: 1.5, previous: null })).toBe(false);
    expect(ok({ workspace: "", revision: 1, previous: null })).toBe(false);
    expect(ok({ workspace: "alpha", revision: 2, previous: 1, shape: {} })).toBe(false);
  });
});

describe("usage event payloads", () => {
  it("are strict: unknown keys, off-ladder percent and bad days are rejected", () => {
    const bad = (type: string, data: unknown) => V1EventSchema.safeParse({ ...ev(type), data }).success;
    expect(bad("usage.budget-warning", { ...(DATA["usage.budget-warning"] as object), x: 1 })).toBe(false);
    expect(bad("usage.budget-warning", { ...(DATA["usage.budget-warning"] as object), percent: 90 })).toBe(false);
    expect(bad("usage.budget-warning", { ...(DATA["usage.budget-warning"] as object), mode: "none" })).toBe(false);
    expect(bad("usage.summary", { ...(DATA["usage.summary"] as object), costUsd: 1 })).toBe(false);
    expect(bad("usage.summary", { day: "yesterday", machine: "m", rows: 1 })).toBe(false);
    expect(bad("usage.summary", { day: "2026-12-01", machine: "m", rows: 1 })).toBe(true);
  });

  it("reach owner and device scopes only", () => {
    for (const type of ["usage.budget-warning", "usage.summary"]) {
      expect(eventVisibleToScope({ kind: "owner" }, { type })).toBe(true);
      expect(eventVisibleToScope({ kind: "device" }, { type })).toBe(true);
      expect(eventVisibleToScope({ kind: "wolf" }, { type })).toBe(false);
      expect(eventVisibleToScope({ kind: "machine" }, { type })).toBe(false);
      expect(eventVisibleToScope({ kind: "wolf", workspaces: ["w"] }, { type, workspace: "w" })).toBe(false);
    }
  });
});

describe("wolf message events", () => {
  it("carry the id and status only and reach owner and device scopes only", () => {
    const ok = (data: unknown) => V1EventSchema.safeParse({ ...ev("message.changed"), data }).success;
    expect(ok({ messageId: "msg-1", status: "declined" })).toBe(true);
    expect(ok({ messageId: "msg-1", status: "sent", text: "secret" })).toBe(false);
    expect(eventVisibleToScope({ kind: "owner" }, { type: "message.changed" })).toBe(true);
    expect(eventVisibleToScope({ kind: "device" }, { type: "message.changed" })).toBe(true);
    expect(eventVisibleToScope({ kind: "wolf" }, { type: "message.changed" })).toBe(false);
    expect(eventVisibleToScope({ kind: "machine" }, { type: "message.changed" })).toBe(false);
  });
});

describe("kb event data", () => {
  it("rejects a kb payload with a missing id, an unknown action or an extra field", () => {
    const kb = (type: string, data: unknown) => V1EventSchema.safeParse({ ...ev(type), data }).success;
    expect(kb("kb.committed", { domain: "wolfpack" })).toBe(false); // no commit id
    expect(kb("kb.curated", { domain: "" })).toBe(false);
    expect(kb("kb.entry-managed", { ...(DATA["kb.entry-managed"] as object), action: "rename" })).toBe(false);
    expect(kb("kb.entry-managed", { ...(DATA["kb.entry-managed"] as object), reason: "x" })).toBe(false);
    expect(kb("kb.entry-managed", { domain: "wolfpack", entryId: "e", action: "move", actor: "o" })).toBe(true); // revision is optional
  });
});

describe("event filters", () => {
  it("parses types as a comma list with group wildcards and rejects unknown names", () => {
    expect(EventsQuerySchema.parse({ types: "work.created,thread.*", workspace: "w" })).toEqual({ types: ["work.created", "thread.*"], workspace: "w" });
    expect(EventsQuerySchema.safeParse({ types: "work.bound" }).success).toBe(false);
    expect(EventsQuerySchema.safeParse({ bogus: 1 }).success).toBe(false);
  });

  it("matches by type, wildcard and workspace", () => {
    const f = EventsQuerySchema.parse({ types: "work.*", workspace: "w" });
    expect(matchesEventFilter(f, { type: "work.created", workspace: "w" })).toBe(true);
    expect(matchesEventFilter(f, { type: "work.created", workspace: "x" })).toBe(false);
    expect(matchesEventFilter(f, { type: "thread.closed", workspace: "w" })).toBe(false);
  });
});

describe("per-scope event rule", () => {
  it("denies by default and bounds wolves to their workspaces", () => {
    expect(eventVisibleToScope({ kind: "owner" }, { type: "usage.budget-warning" })).toBe(true);
    expect(eventVisibleToScope({ kind: "wolf" }, { type: "usage.budget-warning" })).toBe(false);
    expect(eventVisibleToScope({ kind: "wolf", workspaces: ["w"] }, { type: "work.created", workspace: "w" })).toBe(true);
    expect(eventVisibleToScope({ kind: "wolf", workspaces: ["w"] }, { type: "work.created", workspace: "x" })).toBe(false);
    expect(eventVisibleToScope({ kind: "wolf", workspaces: ["w"] }, { type: "machine.offline" })).toBe(true);
    expect(eventVisibleToScope({ kind: "machine" }, { type: "work.created" })).toBe(false);
  });
});
