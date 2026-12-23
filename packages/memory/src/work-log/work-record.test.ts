import { describe, it, expect } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { LlmInfraError } from "@wolfpack/engine";
import { runInTurnContext } from "../den/turn-context.js";
import { stripSources, parseRecordLines, formatSources } from "@wolfpack/work/node";
import {
  consolidateWorkRecords,
  HttpWorkRecordStore,
  InMemoryWorkRecordStore,
  extractRecord,
  renderRecord,
  renderWorkingDocument,
  renderFeatureRecord,
  renderFeatureView,
  replaceRecordSection,
  withoutRecord,
  resolveSources,
  recordLines,
  findRecordLine,
  RECORD_CAP,
  DOCUMENT_CAP,
  type WorkRecord,
  type WorkRecordItem,
  type WorkRecordStore,
  WorkApiError,
} from "./work-record.js";
import { WorkPendingState } from "./work-pending.js";

const REC = "## Record\n\n### Decisions\n\n- Use X — why: Y";

const PLAN = [
  "## Plan",
  "",
  "Do the thing.",
  "",
  "### Record keeping",
  "",
  "This H3 mentions Record but is not the section.",
  "",
  "## Records of the old system",
  "",
  "Not the section either.",
  "",
  "```md",
  "## Record",
  "not a heading: inside a fence",
  "```",
  "",
  "## Notes",
  "",
  "keep   me  exactly\t as is",
].join("\n");

describe("replaceRecordSection", () => {
  it("appends the section at the end when the document has none, plan untouched", () => {
    const out = replaceRecordSection(PLAN, REC);
    expect(out.startsWith(PLAN)).toBe(true);
    expect(out).toBe(`${PLAN}\n\n${REC}\n`);
    expect(extractRecord(out)).toBe(REC);
  });

  it("ignores look-alike headings and fenced '## Record' lines", () => {
    expect(extractRecord(PLAN)).toBeNull();
    expect(withoutRecord(PLAN)).toBe(PLAN);
  });

  it("replaces only the Record section, byte for byte elsewhere", () => {
    const doc = `${PLAN}\n\n## Record\n\n- old one\n- old two\n\n## After\n\nafter text  \n`;
    const out = replaceRecordSection(doc, REC);
    const start = doc.indexOf("## Record\n\n- old");
    const after = doc.indexOf("## After");
    expect(out.slice(0, start)).toBe(doc.slice(0, start));
    expect(out.slice(out.indexOf("## After"))).toBe(doc.slice(after));
    expect(out).toContain(REC);
    expect(out).not.toContain("old one");
    // the look-alikes survived
    expect(out).toContain("### Record keeping");
    expect(out).toContain("```md\n## Record\nnot a heading: inside a fence\n```");
  });

  it("is idempotent", () => {
    const once = replaceRecordSection(`${PLAN}\n\n## Record\n\n- old\n\n## After\n\nx`, REC);
    expect(replaceRecordSection(once, REC)).toBe(once);
  });

  it("works on an empty document and on a Record that is the whole document", () => {
    expect(replaceRecordSection("", REC)).toBe(`${REC}\n`);
    expect(replaceRecordSection(`${REC}\n`, "## Record\n\n- new")).toBe("## Record\n\n- new\n");
  });

  it("keeps the Record's own H3 subsections inside the section", () => {
    const doc = `intro\n\n${renderRecord({ decisions: [{ decision: "a", why: "b" }], changes: ["c"], findings: [], problems: [] })}\n\n## Tail\n\nt`;
    expect(extractRecord(doc)).toContain("### Changes");
    expect(extractRecord(doc)).not.toContain("Tail");
  });
});

describe("renderRecord", () => {
  it("fixed order, empty groups left out, one-line bullets", () => {
    const out = renderRecord({
      decisions: [{ decision: "Use A", why: "B is\nslow" }],
      changes: [],
      findings: ["F"],
      problems: ["P → fix"],
    });
    expect(out).toBe("## Record\n\n### Decisions\n\n- Use A — why: B is slow\n\n### Findings\n\n- F\n\n### Problems & fixes\n\n- P → fix");
  });
});

describe("renderWorkingDocument", () => {
  const record = `## Record\n\n### Findings\n\n${Array.from({ length: 40 }, (_, i) => `- finding number ${i} with some words`).join("\n")}`;

  it("passes a small document through", () => {
    const doc = `## Plan\n\nship it\n\n${REC}`;
    expect(renderWorkingDocument(doc)).toBe(doc);
  });

  it("is capped and keeps the Record when the plan is long", () => {
    const doc = `## Plan\n\n${"plan line\n".repeat(900)}\n${record}`;
    const out = renderWorkingDocument(doc);
    expect(out.length).toBeLessThanOrEqual(DOCUMENT_CAP);
    expect(out).toContain("## Plan");
    expect(out).toContain("finding number 39"); // Record intact
    expect(out).toContain("[…]"); // plan clipped
  });

  it("clips the Record last, still leaving the plan a start", () => {
    const big = `## Record\n\n${"- long record bullet text\n".repeat(400)}`;
    const out = renderWorkingDocument(`## Plan\n\nthe plan\n\n${big}`);
    expect(out.length).toBeLessThanOrEqual(DOCUMENT_CAP);
    expect(out).toContain("the plan");
    expect(out).toContain("## Record");
  });

  const lines = Array.from({ length: 200 }, (_, i) => `- 10:00 [w·note] log line number ${i} padding padding`);
  const logDoc = `## Plan\n\nthe plan\n\n## Record\n\n${lines.join("\n")}`;

  it("append mode keeps the newest log lines and marks the dropped older ones", () => {
    const out = renderWorkingDocument(logDoc, DOCUMENT_CAP, { tail: true });
    expect(out.length).toBeLessThanOrEqual(DOCUMENT_CAP);
    expect(out).toContain("log line number 199 ");
    expect(out).not.toContain("log line number 0 ");
    expect(out).toMatch(/… \d+ earlier lines/);
  });

  it("fold mode (default) keeps the head of an over-long Record, as before", () => {
    const out = renderWorkingDocument(logDoc);
    expect(out.length).toBeLessThanOrEqual(DOCUMENT_CAP);
    expect(out).toContain("log line number 0 ");
    expect(out).not.toContain("log line number 199 ");
    expect(out).not.toMatch(/earlier lines/);
  });

  it.each([
    ["paragraph Record", `## Record\n\n${"A sentence of prose. ".repeat(400)}`],
    ["single over-long line", `## Record\n\n- ${"x".repeat(5000)}`],
  ])("clips a %s to the cap in both modes, never to an empty Record", (_n, record) => {
    for (const opts of [undefined, { tail: true }]) {
      const out = renderWorkingDocument(`## Plan\n\nthe plan\n\n${record}`, DOCUMENT_CAP, opts);
      expect(out.length).toBeLessThanOrEqual(DOCUMENT_CAP);
      expect(out).toContain("the plan");
      expect(out).toMatch(/## Record\n\n(A sentence|- x)/);
    }
  });
});

// ── consolidateWorkRecords ───────────────────────────────────────────────────

function fakeStore(items: Record<string, Partial<WorkRecordItem>>, opts: { failGet?: boolean; failSet?: boolean; forbid?: string; closed?: boolean } = {}) {
  const gets: string[] = [];
  const writes: Array<{ id: string; body: string }> = [];
  const store: WorkRecordStore = {
    appendRecord: async () => ({ ok: true }),
    async get(id) {
      gets.push(id);
      if (opts.failGet) throw new Error("Work API unreachable");
      const it = items[id];
      return it ? { id, title: "T", kind: "task", stage: "in_build", body: "", ...it } : null;
    },
    async setRecord(id, record) {
      if (opts.failSet) throw new Error("HTTP 502");
      if (opts.forbid) throw new WorkApiError(403, opts.forbid);
      if (opts.closed) throw new WorkApiError(409, "item is archived; its Record is closed", "record_closed");
      const body = replaceRecordSection(items[id]?.body ?? "", record);
      writes.push({ id, body });
      items[id] = { ...items[id], body };
    },
  };
  return { store, writes, gets };
}

const rec = (over: Partial<WorkRecord> = {}): WorkRecord => ({ decisions: [], changes: [], findings: [], problems: [], ...over });

function fakeEngine(answers: Array<WorkRecord | Error>, prompts: string[] = []) {
  return {
    call: async (_step: string, _schema: unknown, o: { prompt: string }) => {
      prompts.push(o.prompt);
      const a = answers.shift();
      if (!a) throw new Error("no more answers");
      if (a instanceof Error) throw a;
      return a;
    },
  } as unknown as Engine;
}

const obs = (work: string, ...contents: string[]) => contents.map((c, i) => ({ id: `${work}-${i}`, content: c, work }));

describe("consolidateWorkRecords", () => {
  it("writes the Record from the plan + current Record + new observations, replacing only that section", async () => {
    const { store, writes } = fakeStore({
      "work-a": {
        title: "Fix cache",
        successCriteria: "no stale reads",
        body: `## Plan\n\nstep one\n\n## Record\n\n### Findings\n\n- old finding\n\n## Notes\n\nn`,
      },
    });
    const prompts: string[] = [];
    const engine = fakeEngine([rec({ decisions: [{ decision: "Use TTL", why: "simplest" }], findings: ["old finding"] })], prompts);
    const out = await consolidateWorkRecords({ engine, store, observations: obs("work-a", "chose a TTL cache because invalidation is hard") });

    expect(out).toEqual([{ work: "work-a", ids: ["work-a-0"], status: "written", chars: expect.any(Number) }]);
    expect(prompts[0]).toContain("Fix cache");
    expect(prompts[0]).toContain("no stale reads");
    expect(prompts[0]).toContain("step one");
    expect(prompts[0]).toContain("- [r1] old finding");
    expect(prompts[0]).toContain("chose a TTL cache");
    expect(writes).toHaveLength(1);
    expect(writes[0].body.startsWith("## Plan\n\nstep one\n\n## Record")).toBe(true);
    expect(writes[0].body).toContain("- Use TTL — why: simplest");
    expect(writes[0].body.endsWith("## Notes\n\nn")).toBe(true);
  });

  it("groups by work id: one rewrite per item", async () => {
    const { store, writes } = fakeStore({ a: {}, b: {} });
    const engine = fakeEngine([rec({ findings: ["fa"] }), rec({ findings: ["fb"] })]);
    const out = await consolidateWorkRecords({ engine, store, observations: [...obs("a", "x", "y"), ...obs("b", "z")] });
    expect(out.map((o) => `${o.work}:${o.status}`)).toEqual(["a:written", "b:written"]);
    expect(writes.map((w) => w.id)).toEqual(["a", "b"]);
  });

  it("an infra error leaves the observations pending and writes nothing", async () => {
    const { store, writes } = fakeStore({ a: {} });
    const engine = fakeEngine([new LlmInfraError("overloaded")]);
    const out = await consolidateWorkRecords({ engine, store, observations: obs("a", "x") });
    expect(out[0].status).toBe("pending");
    expect(writes).toEqual([]);
  });

  it("a Work API failure (read or write) leaves them pending", async () => {
    for (const opts of [{ failGet: true }, { failSet: true }]) {
      const { store } = fakeStore({ a: {} }, opts);
      const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["f"] })]), store, observations: obs("a", "x") });
      expect(out[0].status).toBe("pending");
    }
  });

  it("archived and deleted items are discarded; having no store leaves them pending", async () => {
    const { store } = fakeStore({ arch: { archived: true } });
    const lines: string[] = [];
    const out = await consolidateWorkRecords({
      engine: fakeEngine([]),
      store,
      observations: [...obs("arch", "x"), ...obs("gone", "y")],
      onProgress: (m) => lines.push(m),
    });
    expect(out).toEqual([
      { work: "arch", ids: ["arch-0"], status: "discarded", reason: "archived" },
      { work: "gone", ids: ["gone-0"], status: "discarded", reason: "deleted" },
    ]);
    expect(lines.join("\n")).toContain("archived");
    const none = await consolidateWorkRecords({ engine: fakeEngine([]), observations: obs("a", "x") });
    expect(none[0]).toMatchObject({ status: "pending", reason: "work-api-unavailable" });
  });

  it("an over-long answer is asked to fold once, then hard-trimmed to the cap", async () => {
    const { store, writes } = fakeStore({ a: {} });
    const fat = rec({ findings: Array.from({ length: 200 }, (_, i) => `finding ${i} ${"x".repeat(60)}`) });
    const prompts: string[] = [];
    const out = await consolidateWorkRecords({ engine: fakeEngine([fat, fat], prompts), store, observations: obs("a", "x") });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Your previous answer rendered");
    expect(out[0].status).toBe("written");
    expect(stripSources(extractRecord(writes[0].body)!).length).toBeLessThanOrEqual(RECORD_CAP);
  });
});

describe("a refused write is its own cause", () => {
  const http = (patchStatus: number) =>
    new HttpWorkRecordStore("http://w", "t", (async (_u: unknown, init?: RequestInit) =>
      init?.method === "PATCH"
        ? new Response(
            JSON.stringify({ error: { code: patchStatus === 403 ? "forbidden" : "server_error", message: `HTTP ${patchStatus}`, requestId: "r1" } }),
            { status: patchStatus },
          )
        : new Response(JSON.stringify({ item: { id: "a", title: "T", kind: "feature", stage: "in_build", domain: "wolfpack", assignee: "alpha" }, body: "" }), {
            status: 200,
          })) as typeof fetch);

  it("a 403 on the Record write is cause forbidden, with the assignee; the backoff state records it", async () => {
    const state = new WorkPendingState(undefined);
    const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["f"] })]), store: http(403), observations: obs("a", "x"), state });
    expect(out[0]).toMatchObject({ status: "pending", cause: "forbidden", assignee: "alpha" });
    // both the hub's words and the assignee are stored, and a refusal has no backoff
    expect(state.entry("a")).toMatchObject({ cause: "forbidden", assignee: "alpha", message: "HTTP 403", tries: 1, nextAttemptAt: 0 });
    expect(state.due("a")).toBe(true);
  });

  it("a 502 on the write stays work-api-unavailable", async () => {
    const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["f"] })]), store: http(502), observations: obs("a", "x") });
    expect(out[0]).toMatchObject({ status: "pending", cause: "work-api-unavailable" });
  });
});

describe("backoff", () => {
  it("a group inside its backoff is skipped unless the run ignores backoff; a failed forced try still updates the state", async () => {
    const state = new WorkPendingState(undefined, () => 1000);
    state.pending("a", "work-api-unavailable");
    const { store, writes } = fakeStore({ a: {} });
    const auto = await consolidateWorkRecords({ engine: fakeEngine([]), store, observations: obs("a", "x"), state });
    expect(auto[0]).toMatchObject({ status: "pending", reason: "backoff", retryAt: 1000 + 5 * 60_000 });
    const manual = await consolidateWorkRecords({
      engine: fakeEngine([rec({ findings: ["f"] })]),
      store,
      observations: obs("a", "x"),
      state,
      ignoreBackoff: true,
    });
    expect(manual[0].status).toBe("written");
    expect(writes).toHaveLength(1);
    const { store: bad } = fakeStore({ a: {} }, { failSet: true });
    state.pending("a", "work-api-unavailable");
    await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["f"] })]), store: bad, observations: obs("a", "x"), state, ignoreBackoff: true });
    expect(state.entry("a")?.tries).toBe(2);
  });
});

describe("Record per feature", () => {
  const withFeature = (feature: string | undefined, work: string, ...contents: string[]) =>
    contents.map((c, i) => ({ id: `${work}-${i}`, content: c, work, ...(feature ? { feature } : {}) }));

  it("two tasks of one feature fold into ONE Record on the feature", async () => {
    const { store, writes } = fakeStore({ f1: { kind: "feature", title: "The feature" }, t1: {}, t2: {} });
    const prompts: string[] = [];
    const out = await consolidateWorkRecords({
      engine: fakeEngine([rec({ findings: ["shared"] })], prompts),
      store,
      observations: [...withFeature("f1", "t1", "from task one"), ...withFeature("f1", "t2", "from task two")],
    });
    expect(out).toEqual([{ work: "f1", ids: ["t1-0", "t2-0"], status: "written", chars: expect.any(Number) }]);
    expect(writes.map((w) => w.id)).toEqual(["f1"]);
    expect(prompts[0]).toContain("The feature");
    expect(prompts[0]).toContain("from task one");
    expect(prompts[0]).toContain("from task two");
  });

  it("observations while bound to the FEATURE itself (work = feature = its id) go to the feature's Record", async () => {
    const { store, writes } = fakeStore({ f1: { kind: "feature", title: "The feature" } });
    const out = await consolidateWorkRecords({
      engine: fakeEngine([rec({ decisions: [{ decision: "rename X", why: "clearer" }] })]),
      store,
      observations: withFeature("f1", "f1", "follow-up: decided to rename X"),
    });
    expect(out.map((o) => [o.work, o.status])).toEqual([["f1", "written"]]);
    expect(writes.map((w) => w.id)).toEqual(["f1"]);
  });

  it("an Inbox task (feature is a container) keeps its own Record", async () => {
    const { store, writes } = fakeStore({ inbox: { kind: "feature", container: true }, t3: {} });
    const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, observations: withFeature("inbox", "t3", "inbox work") });
    expect(out.map((o) => o.work)).toEqual(["t3"]);
    expect(writes.map((w) => w.id)).toEqual(["t3"]);
  });

  it("pending lines with only `work` group on the item", async () => {
    const { store, writes } = fakeStore({ t1: {}, t2: {} });
    const out = await consolidateWorkRecords({
      engine: fakeEngine([rec({ findings: ["a"] }), rec({ findings: ["b"] })]),
      store,
      observations: [...obs("t1", "x"), ...obs("t2", "y")],
    });
    expect(out.map((o) => o.work)).toEqual(["t1", "t2"]);
    expect(writes.map((w) => w.id)).toEqual(["t1", "t2"]);
  });

  it("a deleted, archived or unreadable feature falls back to the item's own Record", async () => {
    for (const items of [{ t: {} }, { f: { kind: "feature", archived: true }, t: {} }]) {
      const { store, writes } = fakeStore(items as Record<string, Partial<WorkRecordItem>>);
      const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["a"] })]), store, observations: withFeature("f", "t", "x") });
      expect(out[0].work).toBe("t");
      expect(writes.map((w) => w.id)).toEqual(["t"]);
    }
    const { store } = fakeStore({ f: { kind: "feature" }, t: {} }, { failGet: true });
    const out = await consolidateWorkRecords({ engine: fakeEngine([]), store, observations: withFeature("f", "t", "x") });
    expect(out[0]).toMatchObject({ work: "t", status: "pending" });
  });

  it("a Record already on a task is left alone", async () => {
    const { store, writes } = fakeStore({ f1: { kind: "feature" }, t1: { body: "## Plan\n\np\n\n## Record\n\n- old" } });
    await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["n"] })]), store, observations: withFeature("f1", "t1", "x") });
    expect(writes.map((w) => w.id)).toEqual(["f1"]);
  });
});

describe("the Record follows the item", () => {
  const one = (work: string, feature?: string) => [{ id: `${work}-0`, content: "c", work, ...(feature ? { feature } : {}) }];

  it("a task moved to another feature folds into its CURRENT feature, not the one stored on the observation", async () => {
    const { store, writes } = fakeStore({ fA: { kind: "feature" }, fB: { kind: "feature" }, t: { partOf: "fB" } });
    const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, observations: one("t", "fA") });
    expect(out.map((o) => [o.work, o.status])).toEqual([["fB", "written"]]);
    expect(writes.map((w) => w.id)).toEqual(["fB"]);
    expect(writes[0].body).toContain("### Findings");
    expect(writes[0].body).toContain("- x");
  });

  it("a task moved out of its feature (partOf null) folds into its own Record, whatever feature the observation stored", async () => {
    const { store, writes } = fakeStore({ fA: { kind: "feature" }, t: { partOf: null } });
    const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, observations: one("t", "fA") });
    expect(out.map((o) => [o.work, o.status])).toEqual([["t", "written"]]);
    expect(writes.map((w) => w.id)).toEqual(["t"]);
  });

  it("reads each item at most once per run", async () => {
    const { store, gets } = fakeStore({ f: { kind: "feature" }, t1: { partOf: "f" }, t2: { partOf: "f" } });
    await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, observations: [...one("t1"), ...one("t2")] });
    expect([...gets].sort()).toEqual(["f", "t1", "t2"]);
  });

  it("a write refused because the item was archived meanwhile discards the observations, like the archived path", async () => {
    const { store } = fakeStore({ f: { kind: "feature" }, t: { partOf: "f" } }, { closed: true });
    const state = new WorkPendingState(undefined, () => 1000);
    const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, state, observations: one("t") });
    expect(out).toEqual([{ work: "f", ids: ["t-0"], status: "discarded", reason: "archived" }]);
    expect(state.entry("f")).toBeUndefined();
  });

  it("the HTTP store carries the hub error code of a refusal", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ error: { code: "conflict", message: "item is archived; its Record is closed", details: { code: "record_closed" }, requestId: "r1" } }),
        { status: 409 },
      )) as unknown as typeof fetch;
    const store = new HttpWorkRecordStore("http://h", "tok", fetchImpl, "wa");
    await expect(store.setRecord("t", "### Findings\n\n- x")).rejects.toMatchObject({ status: 409, code: "record_closed" });
  });

  it("the HTTP store sends no X-Wolf with a per-wolf token", async () => {
    const sent: Record<string, string>[] = [];
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      sent.push(init?.headers as Record<string, string>);
      return new Response(JSON.stringify({ item: { id: "t", title: "T", kind: "task", stage: "in_build", domain: "wolfpack" }, body: null }), { status: 200 });
    }) as unknown as typeof fetch;
    await new HttpWorkRecordStore("http://h", "tok", fetchImpl, null).get("t");
    expect(sent[0].Authorization).toBe("Bearer tok");
    expect(Object.keys(sent[0]).map((k) => k.toLowerCase())).not.toContain("x-wolf");
  });

  it("the HTTP store sends the thread and subagent headers only inside a turn context", async () => {
    const sent: Record<string, string>[] = [];
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      sent.push(init?.headers as Record<string, string>);
      return new Response(JSON.stringify({ item: { id: "t", title: "T", kind: "task", stage: "in_build", domain: "wolfpack" }, body: null }), { status: 200 });
    }) as unknown as typeof fetch;
    const store = new HttpWorkRecordStore("http://h", "tok", fetchImpl, "wa");
    await store.get("t");
    await runInTurnContext({ threadId: "th-1", subagent: "scout" }, () => store.get("t"));
    await runInTurnContext({ threadId: "th-2" }, () => store.get("t"));
    expect(sent[0]).not.toHaveProperty("x-wolfpack-thread-id");
    expect(sent[1]).toMatchObject({ "X-Wolf": "wa", "x-wolfpack-thread-id": "th-1", "x-wolfpack-subagent": "scout" });
    expect(sent[2]).toMatchObject({ "x-wolfpack-thread-id": "th-2" });
    expect(sent[2]).not.toHaveProperty("x-wolfpack-subagent");
  });

  it("a task that cannot be read falls back to the feature stored on the observation", async () => {
    const { store, writes } = fakeStore({ fA: { kind: "feature" } });
    const out = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, observations: one("gone", "fA") });
    expect(out.map((o) => [o.work, o.status])).toEqual([["fA", "written"]]);
    expect(writes.map((w) => w.id)).toEqual(["fA"]);
  });

  it("a 403 is a final 'forbidden' with the hub's message: kept pending, no backoff, tried again on the next run", async () => {
    const msg = "assigned to alpha; only alpha or the owner can change it";
    const { store } = fakeStore({ f: { kind: "feature" }, t: { partOf: "f" } }, { forbid: msg });
    const state = new WorkPendingState(undefined, () => 1000);
    const out = await consolidateWorkRecords({
      engine: fakeEngine([rec({ findings: ["x"] }), rec({ findings: ["x"] })]),
      store,
      state,
      observations: one("t"),
    });
    expect(out[0]).toMatchObject({ work: "f", status: "pending", cause: "forbidden", reason: msg });
    expect(state.entry("f")).toMatchObject({ cause: "forbidden", message: msg });
    expect(state.due("f")).toBe(true);
    const again = await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, state, observations: one("t") });
    expect(again[0]).toMatchObject({ cause: "forbidden", reason: msg });
    expect(again[0].ids).toEqual(["t-0"]);
  });

  it("writes only the Record section through the hub, sending the section name 'Record' and no heading in the text", async () => {
    const calls: Array<{ method: string; body: unknown }> = [];
    const fetchImpl = (async (_u: string, init: { method: string; body?: string }) => {
      calls.push({ method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      return new Response(
        init.method === "GET"
          ? JSON.stringify({ item: { id: "t", kind: "task", stage: "in_build", title: "T", domain: "wolfpack" }, body: "## Plan\n\nmine" })
          : JSON.stringify({ item: { id: "t", kind: "task", stage: "in_build", title: "T", domain: "wolfpack" } }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const store = new HttpWorkRecordStore("http://h", "tok", fetchImpl, "wa");
    await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, observations: one("t") });
    const patch = calls.find((c) => c.method === "PATCH")!.body as { section: { name: string; text: string }; body?: string };
    expect(patch.body).toBeUndefined();
    expect(patch.section.name).toBe("Record");
    expect(patch.section.text.startsWith("### Findings")).toBe(true);
  });

  it("the HTTP store returns the item's etag from get and sends it as If-Match on setRecord only when given", async () => {
    const calls: Array<{ method: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (_u: string, init: { method: string; headers: Record<string, string> }) => {
      calls.push({ method: init.method, headers: init.headers });
      return new Response(
        init.method === "GET"
          ? JSON.stringify({ item: { id: "t", kind: "task", stage: "in_build", title: "T", domain: "wolfpack" }, body: "", etag: "abc123" })
          : JSON.stringify({ item: { id: "t", kind: "task", stage: "in_build", title: "T", domain: "wolfpack" } }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const store = new HttpWorkRecordStore("http://h", "tok", fetchImpl, "wa");
    expect((await store.get("t"))?.etag).toBe("abc123");
    await store.setRecord("t", "- x", { ifMatch: "abc123" });
    await store.setRecord("t", "- y");
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches[0]!.headers["If-Match"]).toBe("abc123");
    expect(patches[1]!.headers["If-Match"]).toBeUndefined();
  });

  it("the HTTP store reports a refused write as a WorkApiError with the status and the hub's message", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: { code: "forbidden", message: "assigned to alpha; only alpha or the owner can change it", requestId: "r1" } }), {
        status: 403,
      })) as unknown as typeof fetch;
    const store = new HttpWorkRecordStore("http://h", "tok", fetchImpl, "wa");
    await expect(store.setRecord("t", "## Record\n\n### Findings\n\n- x")).rejects.toMatchObject({
      status: 403,
      message: "assigned to alpha; only alpha or the owner can change it",
    });
  });
});

describe("renderFeatureView", () => {
  const logBody = (n: number, tag: string) =>
    `## Plan\n\np\n\n## Record\n\n${Array.from({ length: n }, (_, i) => `- 10:00 [w·note] ${tag} line ${i} some words here`).join("\n")}`;
  const task = (i: number, stage = "in_build", body = logBody(30, `t${i}`), archived = false) => ({
    id: `work-wolfpack-T${i}`,
    title: `Task ${i}`,
    stage,
    body,
    ...(archived ? { archived } : {}),
  });
  const feature = { title: "Feat", body: `## Record\n\n${Array.from({ length: 300 }, (_, i) => `- feature fact ${i} with padding words`).join("\n")}` };

  it("stays within the caps with a large Record and 8 open tasks, and counts the rest", () => {
    const open = Array.from({ length: 8 }, (_, i) => task(i));
    const out = renderFeatureView(feature, open);
    const [rec, tasks] = out.split("\n\n## Open tasks");
    expect(rec.length).toBeLessThanOrEqual(2500);
    expect(rec).toContain("feature fact 299 ");
    expect(rec).not.toContain("feature fact 0 ");
    expect(tasks.length + 10).toBeLessThanOrEqual(1500);
    expect(tasks).toContain("work-wolfpack-T4");
    expect(tasks).not.toContain("work-wolfpack-T5");
    expect(tasks).toContain("+3 more");
    expect(tasks).toContain("t0 line 29 "); // newest whole line
    expect(tasks).not.toContain("t0 line 0 ");
  });

  it("leaves out shipped and archived siblings", () => {
    const out = renderFeatureView(feature, [task(1, "shipped"), task(2, "in_build", undefined, true), task(3)]);
    expect(out).not.toContain("work-wolfpack-T1");
    expect(out).not.toContain("work-wolfpack-T2");
    expect(out).toContain("work-wolfpack-T3");
    expect(out).not.toContain("more");
  });

  it("leaves out the bound task", () => {
    const out = renderFeatureView(feature, [task(1), task(2)], "work-wolfpack-T1");
    expect(out).not.toContain("work-wolfpack-T1");
    expect(out).toContain("work-wolfpack-T2");
  });

  it("shows only title and stage for a task with no Record", () => {
    const out = renderFeatureView({ title: "Feat", body: "" }, [task(1, "plan", "## Plan\n\njust a plan")]);
    expect(out).toContain('work-wolfpack-T1 "Task 1" (plan)');
    expect(out).not.toContain("just a plan");
    expect(out).not.toContain("Feature Record");
  });
});

describe("renderFeatureRecord", () => {
  it("names the feature, drops the Record heading, and is capped", () => {
    const out = renderFeatureRecord("Big feature", `## Plan\n\np\n\n${REC}\n`);
    expect(out.startsWith("## Feature Record — Big feature")).toBe(true);
    expect(out).toContain("- Use X — why: Y");
    expect(out).not.toContain("## Record");
    const huge = renderFeatureRecord("F", `## Record\n\n${"- long bullet text\n".repeat(500)}`, 1000);
    expect(huge.length).toBeLessThanOrEqual(1000);
    expect(huge.endsWith("[…]")).toBe(true);
  });
  it("is empty when the feature has no Record", () => {
    expect(renderFeatureRecord("F", "## Plan\n\nx")).toBe("");
    expect(renderFeatureRecord("F", "")).toBe("");
  });
});

// ── sources: where each Record line came from ────────────────────────────────

describe("Record line sources", () => {
  const tsObs = (work: string, ...contents: string[]): Array<{ id: string; timestamp?: string; content: string; work: string }> =>
    contents.map((c, i) => ({ id: `id${i + 1}`, timestamp: `2026-10-27T10:0${i}:00Z`, content: c, work }));
  const run = async (
    answer: unknown,
    body = "",
    observations: Array<{ id: string; timestamp?: string; content: string; work: string }> = tsObs("work-a", "first", "second", "third"),
    prompts: string[] = [],
  ) => {
    const { store, writes } = fakeStore({ "work-a": { body } });
    const engine = fakeEngine([answer as WorkRecord], prompts);
    const out = await consolidateWorkRecords({ engine, store, observations });
    expect(out[0].status).toBe("written");
    return { body: writes[0].body, lines: parseRecordLines(extractRecord(writes[0].body)!), prompts };
  };

  it("a line the model mapped carries only its observations, with timestamps (per line)", async () => {
    const { body, lines, prompts } = await run({
      decisions: [{ decision: "Use TTL", why: "simple", from: ["o2"] }],
      changes: [{ text: "Added cache", from: ["o1", "o3"] }],
      findings: [],
      problems: [],
    });
    expect(prompts[0]).toContain("- [o1] first");
    expect(prompts[0]).toContain("- [o3] third");
    expect(lines.map((l) => [l.text, l.sources, l.batch])).toEqual([
      ["Use TTL — why: simple", [{ id: "id2", timestamp: "2026-10-27T10:01:00Z" }], false],
      [
        "Added cache",
        [
          { id: "id1", timestamp: "2026-10-27T10:00:00Z" },
          { id: "id3", timestamp: "2026-10-27T10:02:00Z" },
        ],
        false,
      ],
    ]);
    expect(body).toContain("- Added cache <!-- src: id1@2026-10-27T10:00:00Z id3@2026-10-27T10:02:00Z -->");
  });

  it("a line without a mapping carries the whole batch, flagged [batch]", async () => {
    const { body, lines } = await run({ decisions: [], changes: ["Added cache", { text: "Dropped refs", from: ["o9"] }], findings: [], problems: [] });
    expect(lines.every((l) => l.batch && l.sources.map((s) => s.id).join() === "id1,id2,id3")).toBe(true);
    expect(body).toContain("<!-- src[batch]: id1@");
  });

  it("an unchanged line keeps its sources; a reworded line unions its refs with the new observations", async () => {
    const first = await run({ decisions: [], changes: [{ text: "Added cache", from: ["o1"] }], findings: [{ text: "TTL is 5m", from: ["o2"] }], problems: [] });
    const second = await run(
      { decisions: [], changes: [{ text: "Added cache", from: [] }], findings: [{ text: "TTL is 10m now", from: ["r2", "o1"] }], problems: [] },
      first.body,
      [{ id: "n1", timestamp: "2026-10-28T09:00:00Z", content: "ttl raised", work: "work-a" }],
    );
    expect(second.prompts[0]).toContain("- [r1] Added cache");
    expect(second.prompts[0]).not.toContain("<!--");
    expect(second.lines.find((l) => l.text === "Added cache")).toMatchObject({ sources: [{ id: "id1" }], batch: false });
    expect(second.lines.find((l) => l.text === "TTL is 10m now")!.sources.map((s) => s.id)).toEqual(["id2", "n1"]);
  });

  it("an older Record without sources still parses and renders; carried lines gain none, new lines get the batch", async () => {
    const old = "## Plan\n\np\n\n## Record\n\n### Findings\n\n- old finding\n";
    expect(parseRecordLines(extractRecord(old)!)).toEqual([expect.objectContaining({ group: "Findings", text: "old finding", sources: [], batch: false })]);
    expect(renderFeatureRecord("F", old)).toContain("- old finding");
    const { body, lines } = await run({ decisions: [], changes: ["new thing"], findings: [{ text: "old finding", from: ["r1"] }], problems: [] }, old);
    expect(lines.find((l) => l.text === "old finding")!.sources).toEqual([]);
    expect(body).toContain("- old finding\n");
    expect(lines.find((l) => l.text === "new thing")!.batch).toBe(true);
  });

  it("the agent's views and the size cap leave the comments out; the document keeps them", async () => {
    const { body } = await run({ decisions: [], changes: [{ text: "Added cache", from: ["o1"] }], findings: [], problems: [] });
    expect(body).toContain("<!--");
    expect(renderFeatureRecord("F", body)).not.toContain("<!--");
    expect(renderFeatureRecord("F", body)).toContain("- Added cache");
    expect(renderWorkingDocument(body)).not.toContain("<!--");
    expect(stripSources(body)).toContain("- Added cache\n");
  });

  it("a reworded line with no rN keeps the sources of the line it replaced, plus the new batch (flagged)", async () => {
    const first = await run({
      decisions: [],
      changes: [],
      findings: [{ text: "The TTL cache expires entries after five minutes", from: ["o2"] }],
      problems: [],
    });
    const second = await run({ decisions: [], changes: [], findings: ["The TTL cache expires entries after ten minutes now"], problems: [] }, first.body, [
      { id: "n1", timestamp: "2026-10-28T09:00:00Z", content: "ttl raised", work: "work-a" },
    ]);
    expect(second.lines[0].sources.map((s) => s.id)).toEqual(["id2", "n1"]);
    expect(second.lines[0].batch).toBe(true);
    // an unrelated new line gets only the batch
    const third = await run(
      { decisions: [], changes: [], findings: ["Something unrelated entirely", "The TTL cache expires entries after five minutes"], problems: [] },
      first.body,
      [{ id: "n2", content: "x", work: "work-a" }],
    );
    expect(third.lines.find((l) => l.text.startsWith("Something"))!.sources.map((s) => s.id)).toEqual(["n2"]);
    expect(third.lines.find((l) => l.text.startsWith("The TTL"))!.batch).toBe(false);
  });

  it("past SOURCE_CAP the comment says +Nmore, and the count survives the next rewrite", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `id${String(i).padStart(2, "0")}`, timestamp: `t${i}`, content: `c${i}`, work: "work-a" }));
    const first = await run({ decisions: [], changes: ["A line"], findings: [], problems: [] }, "", many);
    expect(first.body).toMatch(/<!-- src\[batch\]: (id\d+@t\d+ ){23}id29@t29 \+6more -->/);
    expect(first.lines[0]).toMatchObject({ more: 6 });
    expect(first.lines[0].sources).toHaveLength(24);
    const again = await run({ decisions: [], changes: [{ text: "A line", from: ["r1"] }], findings: [], problems: [] }, first.body, [
      { id: "z", content: "z", work: "work-a" },
    ]);
    expect(again.lines[0].more).toBe(6);
  });

  it("comment delimiters in model text are removed before the line is written", async () => {
    const { body, lines } = await run({ decisions: [], changes: ["Added cache --> x <!-- src: evil@now"], findings: [], problems: [] });
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("Added cache x src: evil@now");
    expect(lines[0].sources.map((s) => s.id)).toEqual(["id1", "id2", "id3"]); // the real ones, not "evil"
    expect(body.match(/<!--/g)).toHaveLength(1);
  });

  it("accepts the model's null/absent `from` and bare strings", async () => {
    const { WorkRecordSchema } = await import("./work-record.js");
    const r = WorkRecordSchema.parse({ decisions: [{ decision: "d", why: "w", from: null }], changes: ["c"], findings: [{ text: "f" }], problems: [] });
    expect(r.decisions[0].from).toEqual([]);
    expect(findRecordLine("## Record\n\n### Changes\n\n- c\n", parseRecordLines("### Changes\n\n- c")[0].ref)?.text).toBe("c");
  });
});

describe("pending entries do not outlive their observations", () => {
  const obs = (feature: string | undefined, work: string) => ({ id: `${work}-0`, content: "c", work, ...(feature ? { feature } : {}) });

  it("a feature-group success clears the orphan entry of the task key", async () => {
    const { store } = fakeStore({ f1: { kind: "feature" }, t1: {} });
    const state = new WorkPendingState(undefined);
    state.pending("t1", "work-api-unavailable");
    state.pending("f1", "work-api-unavailable");
    state.clear("f1"); // make the feature due again
    await consolidateWorkRecords({ engine: fakeEngine([rec({ findings: ["x"] })]), store, state, observations: [obs("f1", "t1")] });
    expect(state.entry("t1")).toBeUndefined();
    expect(state.entry("f1")).toBeUndefined();
  });

  it("a discarded group clears the task entries too", async () => {
    const { store } = fakeStore({ f1: { kind: "feature" }, t1: { archived: true } });
    const state = new WorkPendingState(undefined);
    state.pending("t1", "work-api-unavailable");
    state.pending("t2", "work-api-unavailable");
    state.clear("t1"); // due again
    state.pending("t2", "work-api-unavailable");
    const out = await consolidateWorkRecords({ engine: fakeEngine([]), store, state, observations: [obs(undefined, "t1")] });
    expect(out[0]?.status).toBe("discarded");
    expect(state.entry("t1")).toBeUndefined();
    expect(state.entry("t2")).toBeDefined();
  });
});

// ── appendRecord ─────────────────────────────────────────────────────────────

describe("appendRecord", () => {
  const line = (id: string, text = "did x") => ({ at: "2026-11-09T10:05:00Z", src: "alpha", kind: "change" as const, text, ids: [id] });
  const capture = (status = 200, json: unknown = { ok: true, etag: "e.2", added: 1 }) => {
    const calls: Array<{ url: string; init: { method: string; headers: Record<string, string>; body: string } }> = [];
    const fetchImpl = (async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(json), { status });
    }) as unknown as typeof fetch;
    return { calls, store: new HttpWorkRecordStore("http://h", "tok", fetchImpl, "wa") };
  };

  it("POSTs the lines to the item record with an idempotency key and answers ok on 200", async () => {
    const { calls, store } = capture();
    const lines = [line("o1"), line("o2")];
    expect(await store.appendRecord("work-x-1", lines)).toEqual({ ok: true });
    expect(calls[0].url).toBe("http://h/v1/work/work-x-1/record");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers.Authorization).toBe("Bearer tok");
    expect(calls[0].init.headers["X-Wolf"]).toBe("wa");
    expect(calls[0].init.headers["Idempotency-Key"]).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    expect(JSON.parse(calls[0].init.body)).toEqual({ lines });
  });

  it("derives the same key for the same lines in any order, another for other lines, and uses an explicit key as given", async () => {
    const { calls, store } = capture();
    await store.appendRecord("t", [line("o1"), line("o2")]);
    await store.appendRecord("t", [line("o2"), line("o1")]);
    await store.appendRecord("t", [line("o3")]);
    await store.appendRecord("t", [line("o1")], { idempotencyKey: "mine-1" });
    const keys = calls.map((c) => c.init.headers["Idempotency-Key"]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).toBe("mine-1");
  });

  it("maps 409 log_full, an archived item, a refusal and an outage to results without throwing", async () => {
    expect(
      await capture(409, { error: { code: "conflict", message: "full", details: { code: "log_full" }, requestId: "r1" } }).store.appendRecord("t", [
        line("o1"),
      ]),
    ).toEqual({ ok: false, code: "log_full" });
    expect(
      await capture(409, { error: { code: "conflict", message: "closed", details: { code: "record_closed" }, requestId: "r1" } }).store.appendRecord("t", [
        line("o1"),
      ]),
    ).toEqual({ ok: false, code: "archived", message: "closed" });
    expect(await capture(403, { error: { code: "forbidden", message: "no", requestId: "r1" } }).store.appendRecord("t", [line("o1")])).toEqual({
      ok: false,
      code: "forbidden",
      message: "no",
    });
    expect(
      await capture(502, { error: { code: "server_error", message: "bad gateway", requestId: "r1" } }).store.appendRecord("t", [line("o1")]),
    ).toMatchObject({ ok: false, code: "error" });
    expect(await capture(500, { error: { code: "server_error", message: "boom", requestId: "r1" } }).store.appendRecord("t", [line("o1")])).toEqual({
      ok: false,
      code: "error",
      message: "boom",
    });
    const down = new HttpWorkRecordStore(
      "http://h",
      "tok",
      (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
      "wa",
    );
    expect(await down.appendRecord("t", [line("o1")])).toEqual({ ok: false, code: "error", message: "ECONNREFUSED" });
  });

  it("the in-memory store appends, dedupes by line ids, and refuses past the cap and on archived items", async () => {
    const mem = new InMemoryWorkRecordStore({
      t: { id: "t", title: "T", kind: "task", stage: "in_build", body: "## Plan\n\np" },
      a: { id: "a", title: "A", kind: "task", stage: "shipped", archived: true, body: "" },
    });
    expect(await mem.appendRecord("t", [line("o1", "first")])).toEqual({ ok: true });
    expect(await mem.appendRecord("t", [line("o1", "first"), line("o2", "second")])).toEqual({ ok: true });
    const body = (await mem.get("t"))!.body;
    expect(body).toContain("## Plan\n\np");
    expect(body.match(/first/g)).toHaveLength(1);
    expect(body).toContain("- 10:05 [alpha\u00b7change] second <!-- src:o2 -->");
    const big = (p: string) => Array.from({ length: 20 }, (_, i) => line(`${p}${i}`, "y".repeat(240)));
    expect(await mem.appendRecord("t", big("b"))).toEqual({ ok: true });
    const full = (await mem.get("t"))!.body;
    expect(await mem.appendRecord("t", big("c"))).toEqual({ ok: false, code: "log_full" });
    expect((await mem.get("t"))!.body).toBe(full);
    expect(await mem.appendRecord("a", [line("o1")])).toMatchObject({ ok: false, code: "archived" });
  });

  it("the in-memory store measures the cap on visible text like the hub: ids beside little text pass, text past the cap and ids past 10x refuse", async () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `distilled:work-wolfpack-ttXm1c6:change:${i}`);
    const bodyWith = (n: number) => `## Record\n\n- 10:00 [a\u00b7change] earlier lines compacted <!-- src:${ids(n).join(",")} -->\n`;
    const mk = (n: number) => new InMemoryWorkRecordStore({ f: { id: "f", title: "F", kind: "feature", stage: "in_build", body: bodyWith(n) } });
    expect(await mk(90).appendRecord("f", [line("n1", "new")])).toEqual({ ok: true });
    expect(
      await mk(90).appendRecord(
        "f",
        Array.from({ length: 20 }, (_, i) => line(`n${i}`, "x".repeat(230))),
      ),
    ).toEqual({ ok: false, code: "log_full" });
    expect(await mk(1000).appendRecord("f", [line("n1", "new")])).toEqual({ ok: false, code: "log_full" });
  });

  it("sends group in the record body, and the in-memory store inserts under that ### heading (creating it) like the hub", async () => {
    const { calls, store } = capture();
    await store.appendRecord("f", [line("o1")], { group: "Findings" });
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ group: "Findings" });
    const mem = new InMemoryWorkRecordStore({
      f: {
        id: "f",
        title: "F",
        kind: "feature",
        stage: "in_build",
        body: "## Record\n\n### Changes\n\n- 09:00 [x\u00b7Changes] old <!-- src:a -->\n\n### Findings\n\n- 09:01 [x\u00b7Findings] older <!-- src:b -->",
      },
    });
    await mem.appendRecord("f", [line("o2", "new change")], { group: "Changes" });
    await mem.appendRecord("f", [line("o3", "new decision")], { group: "Decisions" });
    expect((await mem.get("f"))!.body).toBe(
      "## Record\n\n### Changes\n\n- 09:00 [x\u00b7Changes] old <!-- src:a -->\n- 10:05 [alpha\u00b7change] new change <!-- src:o2 -->\n\n### Findings\n\n- 09:01 [x\u00b7Findings] older <!-- src:b -->\n\n### Decisions\n\n- 10:05 [alpha\u00b7change] new decision <!-- src:o3 -->\n",
    );
  });
});
