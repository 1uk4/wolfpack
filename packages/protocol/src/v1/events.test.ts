import { describe, expect, it } from "vitest";
import { EventsQuerySchema, V1EventSchema, V1_EVENT_SCHEMAS, V1_EVENT_TYPES, eventVisibleToScope, matchesEventFilter } from "./events.js";

// One hand-written sample per wire type (06 §4), independent of the schemas.
const DATA: Record<string, unknown> = {
  "work.created": { itemId: "a", revision: "r1" },
  "work.updated": { itemId: "a", revision: "r2" },
  "work.stage-changed": { itemId: "a", from: "ready", to: "doing" },
  "work.assigned": { itemId: "a", assignee: "wolf-a" },
  "work.record-appended": { itemId: "a", entryId: "e1" },
  "work.graduation-requested": { itemId: "a" },
  "work.graduated": { itemId: "a" },
  "work.archived": { itemId: "a" },
  "work.deleted": { itemId: "a" },
  "request.created": { requestId: "q" },
  "request.decided": { requestId: "q", decision: "approved" },
  "thread.opened": { threadId: "t", wolf: "wolf-a" },
  "thread.focus-changed": { threadId: "t", workspace: "wolfpack", itemId: "a" },
  "thread.closed": { threadId: "t" },
  "thread.card-raised": { threadId: "t", cardId: "c" },
  "thread.card-answered": { threadId: "t", cardId: "c" },
  "presence.changed": { subject: "console-1", online: true },
  "pack.revision": { revision: "p1" },
  "machine.online": { machineId: "m" },
  "machine.offline": { machineId: "m" },
  "wolf.state-changed": { wolf: "wolf-a", state: "idle" },
  "workspace.shape-changed": { workspace: "wolfpack" },
  "kb.committed": { domain: "wolfpack", commit: "abc" },
  "kb.curated": { domain: "wolfpack" },
  "kb.entry-managed": { domain: "wolfpack", entryId: "kb-wolfpack-aaaaaaa", action: "retire", actor: "operator:boss", revision: "retired/kb-wolfpack-aaaaaaa.md" },
  "update.state-changed": { state: "ready" },
  "usage.budget-warning": { wolf: "wolf-a", mode: "soft", percent: 80, perDay: 5, spentUsd: 4.1, day: "2026-12-01" },
  "usage.summary": { day: "2026-12-01", machine: "m", wolf: "wolf-a", rows: 12 },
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
