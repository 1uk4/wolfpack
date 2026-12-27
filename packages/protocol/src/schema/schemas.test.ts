import { describe, expect, it } from "vitest";
import {
  AbortRequestSchema,
  LedgerEntrySchema,
  parseWolfEvent,
  ActorSchema,
  ConsolidateResponseSchema,
  CreateThreadRequestSchema,
  PromoteResponseSchema,
  CreateThreadResponseSchema,
  ERROR_HTTP_STATUS,
  ErrorCodeSchema,
  ErrorEnvelopeSchema,
  MemoryEventSchema,
  KbActivityResponseSchema,
  parseMemoryEvent,
  EventEnvelopeSchema,
  ProtocolVersionSchema,
  SnapshotEventSchema,
  SubmitAckSchema,
  SubmitRequestSchema,
  ThreadDetailSchema,
  ThreadEventSchema,
  ThreadMessageSchema,
  ThreadObjectSchema,
  ThreadSummarySchema,
  SubagentSummarySchema,
  ListChildrenResponseSchema,
  ShowDecisionParamsSchema,
  ShowChecklistParamsSchema,
  checklistProgress,
  ShowGraphParamsSchema,
  parseObjectData,
  OBJECT_TYPES,
  OBJECT_TOOL_TYPES,
  OBJECT_TOOL_PARAMS,
  PinParamsSchema,
  objectToolJsonSchema,
  WolfSummarySchema,
  parseThreadEvent,
} from "../index.js";

const actor = { id: "howler", kind: "operator" as const };
const at = "2026-10-24T12:00:00.000Z";
const env = (id: number) => ({ id, threadId: "howler/home", at, actor });

const summary = { id: "howler/home", wolf: "howler", kind: "home", title: "Home" };
const message = { id: "m1", role: "user", text: "hi", at };
const detail = { ...summary, messages: [message], busy: true, lastEventId: 3 };

// Wire form of the mock's scripted turn (thinking, text, one tool, text).
const turn = [
  { ...env(1), type: "turn-start", turnId: "t1" },
  { ...env(2), type: "thinking-delta", turnId: "t1", text: "Reading. " },
  { ...env(3), type: "text-delta", turnId: "t1", text: "Let me look " },
  { ...env(4), type: "tool-start", turnId: "t1", callId: "c1", name: "read", args: { path: "README.md" } },
  { ...env(5), type: "tool-update", turnId: "t1", callId: "c1", output: "# Wolfpack\n" },
  { ...env(6), type: "tool-end", turnId: "t1", callId: "c1", result: "# Wolfpack\n", isError: false },
  { ...env(7), type: "text-delta", turnId: "t1", text: "done." },
  { ...env(8), type: "turn-end", turnId: "t1", reason: "complete" },
];

describe("version", () => {
  it("is the integer 1", () => {
    expect(ProtocolVersionSchema.parse(1)).toBe(1);
    expect(ProtocolVersionSchema.safeParse(2).success).toBe(false);
  });
});

describe("actor", () => {
  it("parses and rejects", () => {
    expect(ActorSchema.parse(actor)).toEqual(actor);
    expect(ActorSchema.safeParse({ id: "x", kind: "robot" }).success).toBe(false);
    expect(ActorSchema.safeParse({ kind: "wolf" }).success).toBe(false);
  });
});

describe("error envelope", () => {
  it("parses every code and maps each to an HTTP status", () => {
    for (const code of ErrorCodeSchema.options) {
      expect(ErrorEnvelopeSchema.parse({ code, message: "m", retryable: false }).code).toBe(code);
      expect(ERROR_HTTP_STATUS[code]).toBeGreaterThanOrEqual(400);
    }
    expect(ERROR_HTTP_STATUS.busy).toBe(409);
    expect(ERROR_HTTP_STATUS.not_found).toBe(404);
  });
  it("rejects bad code / missing retryable", () => {
    expect(ErrorEnvelopeSchema.safeParse({ code: "teapot", message: "m", retryable: false }).success).toBe(false);
    expect(ErrorEnvelopeSchema.safeParse({ code: "busy", message: "m" }).success).toBe(false);
  });
});

describe("resources", () => {
  it("WolfSummary", () => {
    const w = { id: "howler", name: "howler", host: "local", status: "online" };
    expect(WolfSummarySchema.parse(w)).toEqual(w);
    expect(WolfSummarySchema.safeParse({ ...w, status: "asleep" }).success).toBe(false);
  });
  it("SubagentSummary carries the child-only fields and ThreadSummary no longer does", () => {
    const t = "2026-10-27T12:00:00.000Z";
    const child = {
      ...summary,
      id: "alpha/sub-1a2b3c4d",
      kind: "subagent",
      parentThreadId: "alpha/home",
      agent: "worker",
      state: "running",
      startedAt: t,
      runStartedAt: t,
      step: "bash",
      tokens: 12,
      taskId: "work-acme-x1",
    };
    expect(SubagentSummarySchema.parse(child)).toEqual(child);
    expect(ListChildrenResponseSchema.parse({ threads: [child] }).threads?.[0]).toMatchObject({ state: "running", tokens: 12 });
    expect(SubagentSummarySchema.safeParse({ ...child, parentThreadId: undefined }).success).toBe(false);
    expect(ThreadSummarySchema.parse(child)).not.toHaveProperty("state");
  });
  it("ThreadSummary", () => {
    expect(ThreadSummarySchema.parse(summary)).toEqual(summary);
    expect(ThreadSummarySchema.parse({ ...summary, boundWorkItem: "work-x" }).boundWorkItem).toBe("work-x");
    // additive turn timers: optional, kept when present, absent from an older server
    expect(ThreadSummarySchema.parse(summary).turnStartedAt).toBeUndefined();
    const t = "2026-10-27T12:00:00.000Z";
    expect(ThreadSummarySchema.parse({ ...summary, turnStartedAt: t })).toMatchObject({ turnStartedAt: t });
    expect(ThreadSummarySchema.safeParse({ ...summary, kind: "group" }).success).toBe(false);
  });
  it("thread-message", () => {
    expect(ThreadMessageSchema.parse(message)).toEqual(message);
    const withTools = { ...message, tools: [{ callId: "c1", name: "bash", args: { command: "ls" }, result: "a", isError: false, textOffset: 0 }] };
    expect(ThreadMessageSchema.parse(withTools)).toEqual(withTools);
    expect(ThreadMessageSchema.parse({ ...message, tools: [{ callId: "c1", name: "bash", args: {} }] }).tools).toHaveLength(1);
    expect(ThreadMessageSchema.safeParse({ ...message, tools: [{ name: "bash" }] }).success).toBe(false);
    expect(ThreadMessageSchema.safeParse({ ...message, role: "system" }).success).toBe(false);
    expect(ThreadMessageSchema.safeParse({ ...message, at: "yesterday" }).success).toBe(false);
  });
  it("ThreadDetail", () => {
    expect(ThreadDetailSchema.parse(detail)).toEqual(detail);
    expect(ThreadDetailSchema.safeParse({ ...detail, lastEventId: -1 }).success).toBe(false);
    expect(ThreadDetailSchema.safeParse({ ...summary, messages: [] }).success).toBe(false);
  });
});

describe("events", () => {
  it("parses the whole scripted turn", () => {
    for (const e of turn) {
      const r = parseThreadEvent(e);
      expect(r.kind).toBe("event");
      expect(ThreadEventSchema.parse(e)).toEqual(e);
    }
  });
  it("parses error (with and without turnId) and turn-end reasons", () => {
    expect(ThreadEventSchema.safeParse({ ...env(9), type: "error", message: "boom" }).success).toBe(true);
    expect(ThreadEventSchema.safeParse({ ...env(9), type: "error", turnId: "t1", message: "boom" }).success).toBe(true);
    for (const reason of ["complete", "aborted", "error"]) {
      expect(ThreadEventSchema.safeParse({ ...env(9), type: "turn-end", turnId: "t1", reason }).success).toBe(true);
    }
    expect(ThreadEventSchema.safeParse({ ...env(9), type: "turn-end", turnId: "t1", reason: "meh" }).success).toBe(false);
  });
  it("parses context-changed and rejects one without its flag", () => {
    expect(parseThreadEvent({ ...env(9), type: "context-changed", compacting: true }).kind).toBe("event");
    expect(parseThreadEvent({ ...env(9), type: "context-changed" }).kind).toBe("invalid");
  });
  it("rejects negative / zero / fractional ids and missing actor", () => {
    const e = turn[0];
    expect(ThreadEventSchema.safeParse({ ...e, id: -1 }).success).toBe(false);
    expect(ThreadEventSchema.safeParse({ ...e, id: 0 }).success).toBe(false);
    expect(ThreadEventSchema.safeParse({ ...e, id: 1.5 }).success).toBe(false);
    const { actor: _a, ...noActor } = e;
    expect(ThreadEventSchema.safeParse(noActor).success).toBe(false);
    expect(EventEnvelopeSchema.safeParse(noActor).success).toBe(false);
  });
  it("rejects a known type with a bad payload", () => {
    const r = parseThreadEvent({ ...env(2), type: "text-delta", turnId: "t1" });
    expect(r.kind).toBe("invalid");
  });
  it("snapshot carries baseline thread state, upToId and optional in-flight partial", () => {
    const snap = { ...env(9), type: "snapshot", upToId: 8, thread: detail };
    expect(SnapshotEventSchema.parse(snap)).toEqual(snap);
    const withPartial = { ...snap, inFlight: { turnId: "t2", text: "par", thinking: "hm" } };
    expect(SnapshotEventSchema.parse(withPartial).inFlight?.text).toBe("par");
    expect(SnapshotEventSchema.safeParse({ ...snap, upToId: undefined }).success).toBe(false);
    expect(SnapshotEventSchema.safeParse({ ...snap, thread: summary }).success).toBe(false);
  });
});

describe("ignore-unknown contract", () => {
  it("an unknown type with a valid envelope parses as unknown, not an error", () => {
    const future = { ...env(10), type: "future-madeup-event", whatever: { nested: true } };
    expect(ThreadEventSchema.safeParse(future).success).toBe(false);
    const r = parseThreadEvent(future);
    expect(r.kind).toBe("unknown");
    if (r.kind === "unknown") {
      expect(r.event.envelope.type).toBe("future-madeup-event");
      expect(r.event.envelope.id).toBe(10);
      expect(r.event.raw).toEqual(future);
    }
  });
  it("a consumer loop skips unknown events and keeps the known ones", () => {
    const stream = [turn[0], { ...env(2), type: "future-madeup-event" }, turn[7]];
    const seen = stream.map(parseThreadEvent).flatMap((r) => (r.kind === "event" ? [r.event.type] : []));
    expect(seen).toEqual(["turn-start", "turn-end"]);
  });
  it("a malformed envelope is invalid, even with an unknown type", () => {
    expect(parseThreadEvent({ type: "future-madeup-event" }).kind).toBe("invalid");
    expect(parseThreadEvent(null).kind).toBe("invalid");
  });
});

describe("commands", () => {
  it("SubmitRequest requires whenBusy", () => {
    const ok = { threadId: "howler/home", input: "hi", whenBusy: "reject" };
    expect(SubmitRequestSchema.parse(ok)).toEqual(ok);
    for (const w of ["steer", "followUp", "reject"]) {
      expect(SubmitRequestSchema.safeParse({ ...ok, whenBusy: w }).success).toBe(true);
    }
    expect(SubmitRequestSchema.safeParse({ threadId: "t", input: "hi" }).success).toBe(false);
    expect(SubmitRequestSchema.safeParse({ ...ok, whenBusy: "queue" }).success).toBe(false);
    expect(SubmitRequestSchema.safeParse({ ...ok, whenBusy: "follow_up" }).success).toBe(false);
  });
  it("SubmitAck", () => {
    for (const disposition of ["started", "steered", "queued"]) {
      expect(SubmitAckSchema.safeParse({ messageId: "m1", disposition }).success).toBe(true);
    }
    expect(SubmitAckSchema.safeParse({ messageId: "m1", disposition: "dropped" }).success).toBe(false);
  });
  it("AbortRequest", () => {
    expect(AbortRequestSchema.parse({ threadId: "t" })).toEqual({ threadId: "t" });
    expect(AbortRequestSchema.safeParse({}).success).toBe(false);
  });
  it("CreateThreadRequest allows home and feature (with a work item id); response is a ThreadSummary", () => {
    expect(CreateThreadRequestSchema.parse({ wolf: "howler", kind: "home" })).toEqual({ wolf: "howler", kind: "home" });
    expect(CreateThreadRequestSchema.safeParse({ wolf: "howler", kind: "feature" }).success).toBe(false);
    expect(CreateThreadRequestSchema.parse({ wolf: "howler", kind: "feature", workItemId: "work-x-1" })).toEqual({
      wolf: "howler",
      kind: "feature",
      workItemId: "work-x-1",
    });
    expect(CreateThreadRequestSchema.safeParse({ wolf: "howler", kind: "subagent", workItemId: "w" }).success).toBe(false);
    expect(CreateThreadResponseSchema.parse(summary)).toEqual(summary);
  });
});

describe("MemoryEvent", () => {
  const base = { wolf: "w", timestamp: "2026-10-25T10:00:00.000Z", domain: "wolfpack" };
  const variants = [
    { ...base, type: "observation_captured", threadId: "w/home", target: { kind: "den" }, count: 2, summary: "Cache lookups" },
    { ...base, type: "observation_captured", target: { kind: "work", workId: "work-1", featureId: "work-f" }, count: 1, summary: "x" },
    { ...base, type: "topic_consolidated", target: { kind: "session", topicId: "caching" }, topicId: "caching", observationCount: 3, change: "create" },
    { ...base, type: "contribution_emitted", target: { kind: "den", topicId: "caching" }, contributionId: "caching-abc", lane: "inbox/w" },
    { ...base, type: "memory_notice", target: { kind: "den" }, reason: "use_off", message: "Memory is switched off for the Anthropic key." },
    { ...base, type: "promote_started", target: { kind: "den" }, jobId: "j1" },
    { ...base, type: "consolidate_started", target: { kind: "den" }, jobId: "c1" },
    { ...base, type: "consolidate_finished", target: { kind: "den" }, jobId: "c1", error: "consolidation failed" },
    { ...base, type: "promote_finished", target: { kind: "den" }, jobId: "j1", consolidated: 3, contributions: 1 },
    { ...base, type: "promote_failed", target: { kind: "den" }, jobId: "j1", message: "boom" },
    { ...base, type: "record_written", target: { kind: "work", workId: "work-1", featureId: "work-f" }, observationCount: 3, chars: 1200 },
    { ...base, type: "record_written", target: { kind: "work", workId: "work-1" }, observationCount: 1 },
    { ...base, type: "topic_archived", target: { kind: "den", topicId: "caching" }, topicId: "caching", absorbedInto: "kb-caching-1" },
    { ...base, type: "topic_archived", target: { kind: "den", topicId: "noise" }, topicId: "noise" },
    { ...base, domain: "kb", type: "sweep_started", target: { kind: "den" }, pending: 3 },
    { ...base, domain: "kb", type: "sweep_item", target: { kind: "den" }, from: "w", denTopicId: "caching", outcome: "create", entryId: "kb-caching-1" },
    { ...base, domain: "kb", type: "sweep_item", target: { kind: "den" }, from: "w", denTopicId: "noise", outcome: "reject" },
    {
      ...base,
      domain: "kb",
      type: "sweep_finished",
      target: { kind: "den" },
      processed: 1,
      created: 1,
      merged: 0,
      rejected: 0,
      parked: 0,
      remaining: 2,
      durationMs: 1500,
    },
    {
      ...base,
      domain: "kb",
      type: "sweep_finished",
      target: { kind: "den" },
      processed: 0,
      created: 0,
      merged: 0,
      rejected: 0,
      parked: 0,
      remaining: 1,
      durationMs: 10,
      error: "boom",
    },
  ];

  it("parses every variant (threadId optional)", () => {
    for (const v of variants) expect(parseMemoryEvent(v)).toMatchObject({ kind: "event", event: { type: v.type } });
    expect(new Set(variants.map((v) => v.type))).toEqual(new Set(MemoryEventSchema.options.map((o) => o.shape.type.value)));
  });

  it("a memory event never carries the engine conversation id", () => {
    const r = parseMemoryEvent({ ...variants[0], conversationId: 1 });
    expect(r).toMatchObject({ kind: "event", event: { threadId: "w/home" } });
    expect(r.kind === "event" && "conversationId" in r.event).toBe(false);
  });

  it("promote_finished parses with and without the optional pending count", () => {
    const fin = variants.find((v) => v.type === "promote_finished")!;
    expect(parseMemoryEvent(fin)).toMatchObject({ kind: "event" });
    expect(parseMemoryEvent({ ...fin, pending: 2 })).toMatchObject({ kind: "event", event: { pending: 2 } });
  });

  it("ignores unknown types and flags a known type with a bad payload", () => {
    expect(parseMemoryEvent({ ...base, type: "future_event", target: { kind: "den" } })).toMatchObject({ kind: "unknown" });
    expect(parseMemoryEvent({ ...base, type: "promote_started", target: { kind: "den" } })).toMatchObject({ kind: "invalid" });
    expect(parseMemoryEvent("nope")).toMatchObject({ kind: "invalid" });
  });

  it("sweep_item rejects an outcome it does not know", () => {
    const item = variants.find((v) => v.type === "sweep_item")!;
    expect(parseMemoryEvent({ ...item, outcome: "unclassified" })).toMatchObject({ kind: "invalid" });
  });

  it("is not a ThreadEvent", () => {
    expect(parseThreadEvent(variants[0])).toMatchObject({ kind: "invalid" });
  });
});

describe("memory action responses", () => {
  const counts = { observationsProcessed: 3, topicsCreated: 1, topicsMerged: 1, topicsSkipped: 0, claimsSubmitted: 0, topicIds: ["caching"] };
  it("consolidate: counts and topic ids; optional extras", () => {
    expect(ConsolidateResponseSchema.parse(counts)).toEqual(counts);
    expect(ConsolidateResponseSchema.safeParse({ ...counts, recordsWritten: 2, observationsPending: 1 }).success).toBe(true);
    expect(ConsolidateResponseSchema.safeParse({ ...counts, topicsCreated: -1 }).success).toBe(false);
    const { topicIds: _t, ...noIds } = counts;
    expect(ConsolidateResponseSchema.safeParse(noIds).success).toBe(false);
  });
  it("promote: started | already_running with a job id", () => {
    expect(PromoteResponseSchema.parse({ jobId: "promote-1", status: "started" }).status).toBe("started");
    expect(PromoteResponseSchema.parse({ jobId: "promote-1", status: "already_running" }).status).toBe("already_running");
    expect(PromoteResponseSchema.safeParse({ jobId: "promote-1", status: "done" }).success).toBe(false);
    expect(PromoteResponseSchema.safeParse({ status: "started" }).success).toBe(false);
  });
  it("new error codes map to 409", () => {
    expect(ERROR_HTTP_STATUS.memory_unavailable).toBe(409);
    expect(ERROR_HTTP_STATUS.promote_unavailable).toBe(409);
  });
});

it("memory_busy maps to 409", () => {
  expect(ERROR_HTTP_STATUS.memory_busy).toBe(409);
});

describe("structured objects", () => {
  const decision = {
    options: [
      { id: "a", label: "A" },
      { id: "b", label: "B", detail: "d" },
    ],
    chosen: "a",
    rationale: "r",
  };

  it("ObjectUpsertEventSchema parses with and without textOffset, and rejects a bad rev / empty id", () => {
    const e = { ...env(9), type: "object-upsert", turnId: "t1", objectId: "o1", objectType: "decision", rev: 2, data: decision };
    expect(ThreadEventSchema.parse(e)).toMatchObject({ rev: 2, objectType: "decision" });
    expect(ThreadEventSchema.parse({ ...e, textOffset: 7 })).toMatchObject({ textOffset: 7 });
    expect(ThreadEventSchema.safeParse({ ...e, rev: 0 }).success).toBe(false);
    expect(ThreadEventSchema.safeParse({ ...e, objectId: "" }).success).toBe(false);
    expect(parseThreadEvent({ ...e, objectId: "" }).kind).toBe("invalid");
  });

  it("ThreadObjectSchema and ThreadMessage.objects (optional)", () => {
    const o = { objectId: "o1", type: "decision", rev: 1, data: decision, textOffset: 0 };
    expect(ThreadObjectSchema.parse(o)).toEqual(o);
    expect(ThreadObjectSchema.safeParse({ ...o, rev: -1 }).success).toBe(false);
    expect(ThreadMessageSchema.parse({ ...message, role: "assistant", objects: [o] }).objects).toHaveLength(1);
    expect(ThreadMessageSchema.parse(message).objects).toBeUndefined();
  });

  it("pinning: every show tool takes `pinned`, `pin` takes {objectId, pinned}, and events/objects carry pin state", () => {
    const checklist = { items: [{ id: "i", label: "L", state: "todo" }] };
    const graph = { nodes: [{ id: "n", label: "N", kind: "step", status: "todo" }], edges: [] };
    const payloads = { show_decision: decision, show_checklist: checklist, show_graph: graph } as const;
    for (const [name, data] of Object.entries(payloads)) {
      const spec = OBJECT_TOOL_PARAMS[name as keyof typeof payloads];
      expect(spec.schema.parse({ ...data, objectId: "o", pinned: false })).toMatchObject({ pinned: false });
      expect(spec.schema.safeParse({ ...data, objectId: "o", pinned: "yes" }).success).toBe(false);
      expect(spec.schema.parse({ ...data, objectId: "o" })).not.toHaveProperty("pinned");
      expect(Object.keys(objectToolJsonSchema(name as keyof typeof payloads).properties as object)).toContain("pinned");
    }
    expect(PinParamsSchema.parse({ objectId: "o", pinned: true })).toEqual({ objectId: "o", pinned: true });
    expect(PinParamsSchema.safeParse({ objectId: "o" }).success).toBe(false);
    expect(PinParamsSchema.safeParse({ objectId: "", pinned: true }).success).toBe(false);
    const pin = { ...env(10), type: "object-pin", turnId: "t1", objectId: "o1", pinned: false, pinRev: 2 };
    expect(ThreadEventSchema.parse(pin)).toMatchObject({ type: "object-pin", pinned: false, pinRev: 2 });
    expect(ThreadEventSchema.safeParse({ ...pin, pinRev: 0 }).success).toBe(false);
    const up = { ...env(9), type: "object-upsert", turnId: "t1", objectId: "o1", objectType: "decision", rev: 1, data: decision, pinned: true, pinRev: 1 };
    expect(ThreadEventSchema.parse(up)).toMatchObject({ pinned: true, pinRev: 1 });
    const o = { objectId: "o1", type: "decision", rev: 1, data: decision, pinned: false, pinRev: 3 };
    expect(ThreadObjectSchema.parse(o)).toMatchObject({ pinned: false, pinRev: 3 });
  });

  it("show_view maps the public kinds to the console view kinds and rejects an empty id", () => {
    const spec = OBJECT_TOOL_PARAMS.show_view;
    expect(spec.type).toBe("view");
    expect(parseObjectData("view", { kind: "work-item", id: "work-wolfpack-r6P99xx", title: "T" })).toEqual({
      kind: "work",
      id: "work-wolfpack-r6P99xx",
      title: "T",
    });
    expect(parseObjectData("view", { kind: "kb-entry", id: "kb-wolfpack-abc" })).toEqual({ kind: "kb", id: "kb-wolfpack-abc" });
    // already-mapped data (history replay) is accepted unchanged
    expect(parseObjectData("view", { kind: "kb", id: "x" })).toEqual({ kind: "kb", id: "x" });
    expect(parseObjectData("view", { kind: "work-item", id: "" })).toBeUndefined();
    expect(parseObjectData("view", { kind: "graph", id: "x" })).toBeUndefined();
    expect(spec.schema.safeParse({ kind: "work-item", id: "", objectId: "o" }).success).toBe(false);
    expect(spec.schema.safeParse({ kind: "work-item", id: "w" }).success).toBe(false);
    expect(spec.schema.parse({ kind: "kb-entry", id: "k", objectId: "o", pinned: true })).toMatchObject({ pinned: true });
  });

  it("parseObjectData validates per type and chosen against option ids", () => {
    expect(parseObjectData("decision", decision)).toMatchObject({ chosen: "a" });
    expect(parseObjectData("decision", { ...decision, chosen: "zzz" })).toBeUndefined();
    expect(parseObjectData("decision", { ...decision, options: [] })).toBeUndefined();
    expect(parseObjectData("graph", {})).toBeUndefined();
  });

  it("the type list, tool-name map and tool params agree", () => {
    expect(Object.keys(OBJECT_TOOL_TYPES).sort()).toEqual(Object.keys(OBJECT_TOOL_PARAMS).sort());
    expect(Object.values(OBJECT_TOOL_TYPES).sort()).toEqual([...OBJECT_TYPES].sort());
    for (const [name, v] of Object.entries(OBJECT_TOOL_PARAMS)) expect(OBJECT_TOOL_TYPES[name as keyof typeof OBJECT_TOOL_TYPES]).toBe(v.type);
  });

  it("decision: tool schema and parser agree (non-string title/detail are rejected, not dropped)", () => {
    const o = (over: object = {}) => ({ ...decision, ...over });
    const cases: Array<[string, unknown, boolean]> = [
      ["valid", decision, true],
      ["title ok", o({ title: "T" }), true],
      ["non-string title", o({ title: 5 }), false],
      ["non-string detail", o({ options: [{ id: "a", label: "A", detail: 5 }], chosen: "a" }), false],
      ["unknown chosen", o({ chosen: "zzz" }), false],
      ["no options", o({ options: [] }), false],
      ["empty option id", o({ options: [{ id: "", label: "A" }], chosen: "" }), false],
    ];
    for (const [name, c, ok] of cases) {
      expect([name, ShowDecisionParamsSchema.safeParse({ ...(c as object), objectId: "o" }).success]).toEqual([name, ok]);
      expect([name, parseObjectData("decision", c) !== undefined]).toEqual([name, ok]);
    }
  });

  it("ShowDecisionParamsSchema requires objectId and a chosen id among the options", () => {
    expect(ShowDecisionParamsSchema.safeParse({ ...decision, objectId: "o1" }).success).toBe(true);
    expect(ShowDecisionParamsSchema.safeParse(decision).success).toBe(false);
    expect(ShowDecisionParamsSchema.safeParse({ ...decision, objectId: "o1", chosen: "zzz" }).success).toBe(false);
  });

  describe("checklist", () => {
    const checklist = {
      title: "Ship",
      items: [
        { id: "a", label: "A", state: "done" },
        { id: "b", label: "B", state: "doing", note: "n" },
        { id: "c", label: "C", state: "skipped" },
      ],
    };

    it("parseObjectData accepts valid items and rejects empty, duplicate ids and unknown states", () => {
      expect(parseObjectData("checklist", checklist)).toEqual(checklist);
      expect(parseObjectData("checklist", { items: [] })).toBeUndefined();
      expect(parseObjectData("checklist", { items: [checklist.items[0], { ...checklist.items[1], id: "a" }] })).toBeUndefined();
      expect(parseObjectData("checklist", { items: [{ id: "a", label: "A", state: "finished" }] })).toBeUndefined();
    });

    it("ShowChecklistParamsSchema requires objectId, min 1 item and unique ids", () => {
      expect(ShowChecklistParamsSchema.safeParse({ ...checklist, objectId: "o" }).success).toBe(true);
      expect(ShowChecklistParamsSchema.safeParse(checklist).success).toBe(false);
      expect(ShowChecklistParamsSchema.safeParse({ objectId: "o", items: [] }).success).toBe(false);
      expect(ShowChecklistParamsSchema.safeParse({ objectId: "o", items: [checklist.items[0], checklist.items[0]] }).success).toBe(false);
      expect(ShowChecklistParamsSchema.safeParse({ objectId: "o", items: [{ id: "a", label: "A", state: "nope" }] }).success).toBe(false);
    });

    it("all done plus skipped reaches 100%; all skipped has total 0", () => {
      const p = (states: string[]) =>
        checklistProgress(parseObjectData("checklist", { items: states.map((state, i) => ({ id: `i${i}`, label: "x", state })) })!);
      expect(p(["done", "done", "skipped"])).toEqual({ done: 2, total: 2, skipped: 1 });
      expect(p(["skipped", "skipped"])).toEqual({ done: 0, total: 0, skipped: 2 });
    });

    it("ShowChecklistParamsSchema and parseObjectData agree on a table of cases", () => {
      const it1 = { id: "a", label: "A", state: "todo" };
      const cases: unknown[] = [
        { items: [it1] },
        { items: [] },
        { items: [{ ...it1, id: "" }] },
        { items: [{ ...it1, label: "" }] },
        { items: [{ ...it1, extra: 1 }] },
        { items: [{ ...it1, note: 5 }] },
        { items: [it1, it1] },
        { items: [{ ...it1, state: "bad" }] },
        { title: 3, items: [it1] },
        { items: [{ ...it1, note: "n" }], title: "t" },
      ];
      for (const c of cases) {
        // Duplicate ids are enforced by the tool-params refine, so compare against the schema the tool really uses.
        const z = ShowChecklistParamsSchema.safeParse({ ...(c as object), objectId: "o" }).success;
        expect([JSON.stringify(c), parseObjectData("checklist", c) !== undefined]).toEqual([JSON.stringify(c), z]);
      }
    });

    it("progress is derived: done over total", () => {
      expect(checklistProgress(parseObjectData("checklist", checklist)!)).toEqual({ done: 1, total: 2, skipped: 1 });
    });
  });
});

describe("graph object", () => {
  const node = (id: string, status = "todo") => ({ id, label: id.toUpperCase(), kind: "step", status });
  const graph = {
    title: "Plan",
    nodes: [node("a", "done"), node("b", "doing"), node("c")],
    edges: [
      { from: "b", to: "a" },
      { from: "c", to: "b" },
    ],
  };

  it("parseObjectData accepts a valid DAG (open kind, optional detail) and keeps edges", () => {
    expect(parseObjectData("graph", graph)).toMatchObject({
      title: "Plan",
      nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
      edges: [
        { from: "b", to: "a" },
        { from: "c", to: "b" },
      ],
    });
    expect(parseObjectData("graph", { nodes: [{ ...node("a"), kind: "epic", detail: "d" }], edges: [] })).toBeDefined();
  });

  it("rejects dangling edges, self-loops, cycles, duplicate ids, empty nodes and bad status", () => {
    expect(parseObjectData("graph", { ...graph, edges: [{ from: "b", to: "zzz" }] })).toBeUndefined();
    expect(parseObjectData("graph", { ...graph, edges: [{ from: "zzz", to: "a" }] })).toBeUndefined();
    expect(parseObjectData("graph", { ...graph, edges: [{ from: "a", to: "a" }] })).toBeUndefined();
    expect(
      parseObjectData("graph", {
        ...graph,
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "c" },
          { from: "c", to: "a" },
        ],
      }),
    ).toBeUndefined();
    expect(parseObjectData("graph", { ...graph, nodes: [node("a"), node("a")], edges: [] })).toBeUndefined();
    expect(parseObjectData("graph", { nodes: [], edges: [] })).toBeUndefined();
    expect(parseObjectData("graph", { ...graph, nodes: [node("a", "weird")], edges: [] })).toBeUndefined();
  });

  it("ShowGraphParamsSchema requires objectId and rejects the same invalid graphs with a message", () => {
    expect(ShowGraphParamsSchema.safeParse({ ...graph, objectId: "g" }).success).toBe(true);
    expect(ShowGraphParamsSchema.safeParse(graph).success).toBe(false);
    const dangling = ShowGraphParamsSchema.safeParse({ ...graph, objectId: "g", edges: [{ from: "b", to: "zzz" }] });
    expect(dangling.success).toBe(false);
    expect(JSON.stringify(dangling.error?.issues)).toMatch(/unknown node id/);
    const self = ShowGraphParamsSchema.safeParse({ ...graph, objectId: "g", edges: [{ from: "a", to: "a" }] });
    expect(JSON.stringify(self.error?.issues)).toMatch(/self-loop/);
    const cycle = ShowGraphParamsSchema.safeParse({
      ...graph,
      objectId: "g",
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
      ],
    });
    expect(JSON.stringify(cycle.error?.issues)).toMatch(/cycle/);
  });

  const n = (id: string, over: Record<string, unknown> = {}) => ({ ...node(id), ...over });
  const many = (k: number) => Array.from({ length: k }, (_, i) => node(`n${i}`));
  const cases: Array<[string, unknown, boolean]> = [
    ["valid", graph, true],
    ["valid, no edges, open kind", { nodes: [n("a", { kind: "epic", detail: "d" })], edges: [] }, true],
    ["dangling", { ...graph, edges: [{ from: "b", to: "zzz" }] }, false],
    ["self-loop", { ...graph, edges: [{ from: "a", to: "a" }] }, false],
    [
      "cycle",
      {
        ...graph,
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "c" },
          { from: "c", to: "a" },
        ],
      },
      false,
    ],
    ["duplicate id", { nodes: [n("a"), n("a")], edges: [] }, false],
    [
      "duplicate edge",
      {
        ...graph,
        edges: [
          { from: "b", to: "a" },
          { from: "b", to: "a" },
        ],
      },
      false,
    ],
    ["empty nodes", { nodes: [], edges: [] }, false],
    ["bad status", { nodes: [n("a", { status: "weird" })], edges: [] }, false],
    ["empty id", { nodes: [n("")], edges: [] }, false],
    ["empty label", { nodes: [n("a", { label: "" })], edges: [] }, false],
    ["empty kind", { nodes: [n("a", { kind: "" })], edges: [] }, false],
    ["empty edge end", { ...graph, edges: [{ from: "", to: "a" }] }, false],
    ["non-string title", { ...graph, title: 5 }, false],
    ["non-string detail", { nodes: [n("a", { detail: 5 })], edges: [] }, false],
    ["non-string label", { nodes: [n("a", { label: 5 })], edges: [] }, false],
    ["missing edges", { nodes: [n("a")] }, false],
    ["101 nodes", { nodes: many(101), edges: [] }, false],
    ["100 nodes ok", { nodes: many(100), edges: [] }, true],
    ["301 edges", { nodes: many(100), edges: Array.from({ length: 301 }, (_, i) => ({ from: `n${(i % 99) + 1}`, to: `n${Math.floor(i / 99)}` })) }, false],
    ["long id", { nodes: [n("x".repeat(65))], edges: [] }, false],
    ["long label", { nodes: [n("a", { label: "x".repeat(121) })], edges: [] }, false],
    ["long kind", { nodes: [n("a", { kind: "x".repeat(33) })], edges: [] }, false],
    ["long detail", { nodes: [n("a", { detail: "x".repeat(501) })], edges: [] }, false],
    ["max-length strings ok", { nodes: [n("x".repeat(64), { label: "x".repeat(120), kind: "x".repeat(32), detail: "x".repeat(500) })], edges: [] }, true],
  ];
  it.each(cases)("tool schema and parser agree: %s", (_name, c, ok) => {
    const viaSchema = ShowGraphParamsSchema.safeParse({ ...(c as object), objectId: "g" }).success;
    const viaParser = parseObjectData("graph", c) !== undefined;
    expect(viaSchema).toBe(ok);
    expect(viaParser).toBe(ok);
  });

  it("errors are specific: cycle lists the nodes, caps and duplicates are named", () => {
    const msg = (c: object) => JSON.stringify(ShowGraphParamsSchema.safeParse({ ...c, objectId: "g" }).error?.issues);
    expect(
      msg({
        nodes: [node("a"), node("b")],
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "a" },
        ],
      }),
    ).toMatch(/cycle.*a, b|cycle.*b, a/);
    expect(
      msg({
        ...graph,
        edges: [
          { from: "b", to: "a" },
          { from: "b", to: "a" },
        ],
      }),
    ).toMatch(/duplicate edge/);
    expect(msg({ nodes: many(101), edges: [] })).toMatch(/100/);
  });
});

describe("subagent threads", () => {
  it("a summary carries the parent and the child fields, all optional", () => {
    const plain = { id: "w/home", wolf: "w", kind: "home", title: "Home" };
    expect(ThreadSummarySchema.parse(plain)).toEqual(plain);
    const child = {
      id: "w/sub-1",
      wolf: "w",
      kind: "subagent",
      title: "scout",
      parentThreadId: "w/home",
      agent: "scout",
      state: "queued",
      queuePosition: 2,
      startedAt: "2026-10-27T10:00:00.000Z",
      step: "read",
      tokens: 10,
      taskId: "work-w-abc",
    };
    expect(SubagentSummarySchema.parse(child)).toEqual(child);
    expect(SubagentSummarySchema.safeParse({ ...child, state: "paused" }).success).toBe(false);
  });

  it("ledger entries and the thread-updated wolf event parse", () => {
    const entry = { id: 1, at: "2026-10-27T10:00:00.000Z", from: "owner", to: "child", kind: "steer", text: "hi" };
    expect(LedgerEntrySchema.parse(entry)).toEqual(entry);
    expect(LedgerEntrySchema.safeParse({ ...entry, kind: "shout" }).success).toBe(false);
    const ev = {
      type: "thread-updated",
      id: 3,
      wolf: "w",
      at: "2026-10-27T10:00:00.000Z",
      thread: { id: "w/sub-1", wolf: "w", kind: "subagent", title: "t", state: "running" },
    };
    expect(parseWolfEvent(ev).kind).toBe("event");
  });
});

describe("thread focus wolf events", () => {
  const head = { id: 4, wolf: "alpha", at: "2026-11-27T10:00:00.000Z" };
  it("thread.focus-changed data parses, with a focus or a cleared one", () => {
    const set = {
      ...head,
      type: "thread.focus-changed",
      data: { threadId: "alpha/home", focus: { workspace: "demo", itemId: "work-demo-abc1234", since: 1764237600000 }, previousItemId: null },
    };
    expect(parseWolfEvent(set).kind).toBe("event");
    expect(parseWolfEvent({ ...set, data: { threadId: "alpha/home", focus: null } }).kind).toBe("event");
    expect(parseWolfEvent({ ...set, data: { threadId: "alpha/home", focus: { workspace: "", since: 1 } } }).kind).toBe("invalid");
  });
  it("thread.closed data parses and needs a reason", () => {
    const ev = { ...head, type: "thread.closed", data: { threadId: "alpha/feature-abc1234", reason: "graduated", itemId: "work-demo-abc1234" } };
    expect(parseWolfEvent(ev).kind).toBe("event");
    expect(parseWolfEvent({ ...ev, data: { threadId: "alpha/feature-abc1234" } }).kind).toBe("invalid");
  });
});

describe("KbActivityResponseSchema", () => {
  const full = {
    generatedAt: "2026-11-05T10:00:00.000Z",
    source: { lane: "hub", hasDecisions: true, curator: "on" },
    incoming: {
      total: 2,
      wolves: [
        {
          wolf: "fenrir",
          pending: 2,
          oldestAgeMs: 5000,
          bad: 1,
          items: [
            { denTopicId: "caching", hash: "abc1234567", ageMs: 5000 },
            { denTopicId: "x", ageMs: 10 },
          ],
        },
      ],
    },
    decisions: {
      items: [
        {
          id: "e1",
          at: "2026-11-05T09:00:00.000Z",
          from: "fenrir",
          denTopicId: "caching",
          hash: "abc",
          outcome: "merge",
          entryId: "kb-1",
          reason: "r",
          superseded: 1,
          routing: { route: "similarity", candidates: [{ id: "kb-1", score: 0.9 }], band: "merge" },
        },
      ],
      nextCursor: "c1",
      total: 1,
      counts: { create: 0, merge: 1, unchanged: 0, reject: 0, parked: 0, unclassified: 0 },
    },
    changes: {
      domains: [
        {
          domain: "wolfpack",
          items: [{ at: "2026-11-05T09:00:00.000Z", entryId: "kb-1", title: "T", action: "retire", from: "fenrir", denTopicId: "caching" }],
        },
      ],
    },
    sweep: { running: false, last: { finishedAt: "2026-11-05T09:30:00.000Z", processed: 3, error: "boom" } },
  };
  const empty = {
    generatedAt: "2026-11-05T10:00:00.000Z",
    source: { lane: "custom", hasDecisions: false, curator: "unknown" },
    incoming: { total: 0, wolves: [] },
    decisions: { items: [], total: 0, counts: { create: 0, merge: 0, unchanged: 0, reject: 0, parked: 0, unclassified: 0 } },
    changes: { domains: [] },
  };
  it("round-trips a full and an empty response", () => {
    expect(KbActivityResponseSchema.parse(full)).toEqual(full);
    expect(KbActivityResponseSchema.parse(empty)).toEqual(empty);
  });
  it("keeps sweep.stuckSince when the hub reports a stuck curator", () => {
    const stuck = { ...full, sweep: { running: true, stuckSince: "2026-11-05T09:45:00.000Z" } };
    expect(KbActivityResponseSchema.parse(stuck).sweep?.stuckSince).toBe("2026-11-05T09:45:00.000Z");
  });
  it("tolerates unknown fields and rejects unknown outcomes", () => {
    expect(KbActivityResponseSchema.safeParse({ ...empty, extra: 1 }).success).toBe(true);
    const bad = { ...full, decisions: { ...full.decisions, items: [{ ...full.decisions.items[0], outcome: "weird" }] } };
    expect(KbActivityResponseSchema.safeParse(bad).success).toBe(false);
  });
});

const compactionBase = { id: "entry-1", role: "assistant" as const, text: "", at: "2026-10-29T00:00:00.000Z" };
describe("ThreadMessage.compaction", () => {
  it("accepts a marker with summary and optional reason; stays optional for older servers", () => {
    expect(ThreadMessageSchema.parse({ ...compactionBase, compaction: { summary: "s", reason: "manual" } }).compaction).toEqual({
      summary: "s",
      reason: "manual",
    });
    expect(ThreadMessageSchema.parse(compactionBase).compaction).toBeUndefined();
    expect(ThreadMessageSchema.safeParse({ ...compactionBase, compaction: {} }).success).toBe(false);
  });
});
