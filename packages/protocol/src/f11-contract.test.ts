import { describe, expect, it } from "vitest";
import { ACTIVITY_TARGET_KINDS, parseActivityEvent } from "./activity.js";
import {
  ACTIVITY_PERSISTED_VERBS, ACTIVITY_PERSIST_CAPABILITY, ActivityAnsweredSchema, ActivityRecordSchema, isPersistedActivityVerb, parseActivityRecordBatch,
} from "./activity-record.js";
import {
  PACK_GRAPH_NODE_STATUSES, PACK_GRAPH_REFETCH_ONLY_KINDS, PackGraphSchema, activityTargetToPackGraphId, packGraphIdToActivityTarget,
} from "./graph.js";
import { parseHubEvent } from "./schemas.js";
import { PresenceWolfReportSchema } from "./presence.js";
import { V1_EVENT_SCHEMAS } from "./v1/events.js";

const rec = { v: 1, id: "r1", ts: 1700000000000, verb: "curate-done", actor: { kind: "hub" } };

describe("F11 contract", () => {
  it("the hub event parser yields graph.changed and activity.recorded with their strict payloads, and still skips an unknown type", () => {
    const env = { id: "e1", at: "2026-12-01T00:00:00Z", actor: { kind: "system", id: "hub" } };
    const g = parseHubEvent({ ...env, type: "graph.changed", data: { kinds: ["thread"], revision: 4 } });
    expect(g.kind === "event" && g.event.type === "graph.changed" && g.event.data).toEqual({ kinds: ["thread"], revision: 4 });
    const a = parseHubEvent({ ...env, type: "activity.recorded", workspace: "acme", data: { recordId: "r1", verb: "bound" } });
    expect(a.kind === "event" && a.event.type === "activity.recorded" && a.event.data).toEqual({ recordId: "r1", verb: "bound" });
    expect(parseHubEvent({ ...env, type: "graph.changed", data: { kinds: [] } }).kind).toBe("invalid");
    expect(parseHubEvent({ ...env, type: "future.thing", data: {} }).kind).toBe("unknown");
  });

  it("pins the graph status set", () => {
    expect([...PACK_GRAPH_NODE_STATUSES]).toEqual(["active", "idle", "queued", "offline", "needs-you"]);
    expect([...PACK_GRAPH_REFETCH_ONLY_KINDS]).toEqual(["machine", "workspace", "memory-pipeline"]);
  });

  it("parses thread presence with waiting, step and task, and still parses an older wolf without them", () => {
    const withFields = PresenceWolfReportSchema.parse({ name: "howler", state: "online", threads: [{ id: "t1", waiting: 2, step: "tool", task: "work-demo-AbC1234" }] });
    expect(withFields.threads[0]).toEqual({ id: "t1", waiting: 2, step: "tool", task: "work-demo-AbC1234" });
    expect(PresenceWolfReportSchema.parse({ name: "howler", state: "online", threads: [{ id: "t1" }] }).threads).toEqual([{ id: "t1" }]);
    expect(PresenceWolfReportSchema.safeParse({ name: "howler", state: "online", threads: [{ id: "t1", waiting: -1 }] }).success).toBe(false);
  });

  it("accepts machine and workspace activity targets", () => {
    expect(ACTIVITY_TARGET_KINDS).toEqual(["kb-entry", "kb-section", "work-item", "thread", "domain", "machine", "workspace"]);
    const r = parseActivityEvent({ v: 1, id: "e1", pack: "demo", ts: 1, ttlMs: 1000, verb: "shipped", actor: { kind: "wolf", wolf: "howler" }, target: { kind: "machine", id: "alpha" } });
    expect(r.ok && r.event.target).toEqual({ kind: "machine", id: "alpha" });
  });

  it("persists state changes only", () => {
    expect([...ACTIVITY_PERSISTED_VERBS]).toEqual([
      "bound", "unbound", "subagent-spawned", "subagent-finished", "contribution", "shipped", "needs-you", "answered",
      "work-handoff", "work-reviewed", "memory-observe", "memory-consolidate", "memory-promote", "curate-start", "curate-done",
    ]);
    for (const v of ["thread-active", "thread-idle", "kb-read", "owner-viewing"]) expect(isPersistedActivityVerb(v)).toBe(false);
    expect(ACTIVITY_PERSIST_CAPABILITY).toBe("activity.persist.v1");
  });

  it("parses a strict ActivityRecord with a ref of item id plus revision and rejects extra fields", () => {
    const ok = ActivityRecordSchema.parse({ ...rec, workspace: "acme", ref: { itemId: "work-acme-Ab12345", revision: "r7" }, data: { count: 3 } });
    expect(ok.ref).toEqual({ itemId: "work-acme-Ab12345", revision: "r7" });
    expect(ActivityRecordSchema.safeParse({ ...rec, extra: 1 }).success).toBe(false);
    expect(ActivityRecordSchema.safeParse({ ...rec, verb: "thread-idle" }).success).toBe(false);
  });

  it("keeps the valid records of a batch that has one unknown verb", () => {
    const r = parseActivityRecordBatch([rec, { ...rec, id: "r2", verb: "teleport" }, { ...rec, id: "r3", verb: "curate-start" }]);
    expect(r).toMatchObject({ ok: true, dropped: 1 });
    expect(r.ok && r.records.map((x) => x.id)).toEqual(["r1", "r3"]);
  });

  it("defines the answered event and rejects stray content", () => {
    expect(ActivityAnsweredSchema.parse({ verb: "answered", data: { threadId: "t1", cardId: "c1" } })).toEqual({ verb: "answered", data: { threadId: "t1", cardId: "c1" } });
    expect(ActivityAnsweredSchema.safeParse({ verb: "answered", data: { threadId: "t1", cardId: "c1", text: "hi" } }).success).toBe(false);
  });

  it("maps graph ids to activity targets and back, keeping ent:, work: and den:", () => {
    const cases: [string, { kind: string; id: string }][] = [
      ["ent:kb-alpha-AAA1111", { kind: "kb-entry", id: "kb-alpha-AAA1111" }],
      ["work:work-alpha-ROOT111", { kind: "work-item", id: "work-alpha-ROOT111" }],
      ["mach:alpha", { kind: "machine", id: "alpha" }],
      ["ws:acme", { kind: "workspace", id: "acme" }],
      ["thr:t1", { kind: "thread", id: "t1" }],
      ["dom:alpha", { kind: "domain", id: "alpha" }],
    ];
    for (const [id, target] of cases) {
      expect(packGraphIdToActivityTarget(id)).toEqual(target);
      expect(activityTargetToPackGraphId(target as never)).toBe(id);
    }
    expect(packGraphIdToActivityTarget("den:ranger:topic1")).toBeNull();
    expect(packGraphIdToActivityTarget("ws:")).toBeNull();
    expect(activityTargetToPackGraphId({ kind: "kb-section", id: "s" })).toBeNull();
  });

  it("parses a PackGraph and rejects an unknown status", () => {
    const g = { v: 1, pack: "demo", at: 1, nodes: [{ id: "mach:alpha", kind: "machine", label: "alpha", status: "offline" }], edges: [{ from: "mach:alpha", to: "ws:acme", kind: "hosts" }] };
    expect(PackGraphSchema.parse(g)).toEqual(g);
    expect(PackGraphSchema.safeParse({ ...g, nodes: [{ id: "x", kind: "wolf", label: "x", status: "running" }] }).success).toBe(false);
  });

  it("validates the activity and graph event payloads strictly", () => {
    const env = { id: "ev1", at: "2026-12-02T10:00:00Z", actor: { kind: "system", id: "hub" } };
    expect(V1_EVENT_SCHEMAS["activity.recorded"].safeParse({ ...env, type: "activity.recorded", data: { recordId: "r1", verb: "curate-done", workspace: "acme" } }).success).toBe(true);
    expect(V1_EVENT_SCHEMAS["graph.changed"].safeParse({ ...env, type: "graph.changed", data: { kinds: ["machine"], revision: 4 } }).success).toBe(true);
    expect(V1_EVENT_SCHEMAS["graph.changed"].safeParse({ ...env, type: "graph.changed", data: { kinds: [] } }).success).toBe(false);
    expect(V1_EVENT_SCHEMAS["activity.recorded"].safeParse({ ...env, type: "activity.recorded", data: { recordId: "r1", verb: "x", text: "no" } }).success).toBe(false);
  });
});
