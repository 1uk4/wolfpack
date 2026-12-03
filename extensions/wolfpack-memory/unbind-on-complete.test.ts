import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import createTasksExtension, { readBoundTask as readBound } from "./unified-tasks.js";
import createMemoryExtension from "./unified.js";
import { memoryActionsFor, unregisterMemoryActions } from "./memory-actions.js";
import { bindingFile, readBindingFile, writeBindingFile } from "./conversation-binding.js";
import { WorkClient } from "./work-client.js";
import { V1ClientError } from "@wolfpack/client";
import { unbindCompleted, unbindOnGraduation, writeUnboundNotice } from "@wolfpack/memory";

// The same task tools on the durable stack: an in-memory Work API behind fetch.
type Item = Record<string, any>;
let items: Map<string, Item>;
let n: number;
const add = (o: Item) => {
  const id = `work-${++n}`;
  items.set(id, { id, stage: "plan", log: [], container: false, assignee: "howler", domain: "wolfpack", body: null, partOf: null, dependsOn: [], title: "t", kind: "task", ...o });
  return items.get(id)!;
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
async function fetchImpl(url: string | URL, init: RequestInit = {}) {
  const u = new URL(String(url));
  const m = u.pathname.replace(/^\/v1\/work\/?/, "");
  const body = init.body ? JSON.parse(String(init.body)) : {};
  if (init.method === "POST" && m === "") { const it = add(body); return json({ item: it }); }
  if (init.method === "GET" && m === "") {
    const partOf = u.searchParams.get("partOf");
    return json({ items: [...items.values()].filter((i) => !partOf || i.partOf === partOf) });
  }
  const rec = /^(.+)\/record$/.exec(m);
  if (init.method === "POST" && rec && items.get(rec[1]!)) {
    for (const l of body.lines) items.get(rec[1]!)!.log.push({ at: "now", text: l.text });
    return json({ ok: true, etag: "1.1", added: body.lines.length });
  }
  const it = items.get(m);
  if (!it) return json({ error: { code: "not_found", message: "not found" } }, 404);
  if (init.method === "GET") return json({ item: it, body: it.body });
  if (init.method === "PATCH") {
    if (body.stage) it.stage = body.stage;
    if (body.note) it.log.push({ at: "now", text: body.note });
    if (typeof body.body === "string") it.body = body.body;
    return json({ item: it });
  }
  return json({ error: "unsupported" }, 400);
}

let den: string;
let ext: ReturnType<typeof createTasksExtension>;
const readBoundTask = (d: string) => readBound({ wolfDen: d, conversationId: 1 });
const tool = (name: string) => ext.tools!.find((t) => t.name === name)!;
const run = async (name: string, args: Record<string, unknown> = {}, conversationId = 1) =>
  (await tool(name).execute(args, { cwd: den, wolfDen: den, wolfName: "howler", conversationId })).content[0].text;
const sectionText = (name: string, conversationId = 1) => ext.sections!.find((s) => s.name === name)!.render({ wolfDen: den, wolfName: "howler", conversationId } as any) as Promise<string>;

beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "bind-d-"));
  items = new Map();
  n = 0;
  vi.stubEnv("PI_SUBAGENT_AGENT", ""); // these tests run as the main session
  vi.stubEnv("WORK_ENDPOINT", "http://127.0.0.1:1");
  vi.stubEnv("WORK_TOKEN", "t");
  vi.stubGlobal("fetch", fetchImpl);
  ext = createTasksExtension({}, { wolfDen: den, wolfName: "howler", domains: ["wolfpack"], wolfConfig: {} });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(den, { recursive: true, force: true });
});


const bind = (cid: number, workId: string, featureId?: string) =>
  writeBindingFile(den, cid, { workId, domain: "wolfpack", boundAt: "2026-10-27T00:00:00Z", ...(featureId ? { featureId } : {}) });
const NOTICE = (t: string) => `Your previous work item ${t} is complete and you are unbound. Don't add work to it; new work needs a new or different item (task_create or task_bind).`;

describe("completing a work item unbinds its conversations", () => {
  it("shipping a task unbinds the other conversation bound to it, the shipper binds the next sibling", async () => {
    const f = add({ kind: "feature", title: "F" });
    const t1 = add({ kind: "task", title: "One", partOf: f.id });
    const t2 = add({ kind: "task", title: "Two", partOf: f.id });
    bind(1, t1.id, f.id);
    bind(2, t1.id, f.id); // a second conversation on the same task (e.g. a thread)
    const r = await run("task_done", { confirm: false }, 1);
    expect(r).toContain(`Bound to next: [${t2.id}]`);
    expect(r).toContain(`One (${t1.id}) is complete; you are no longer bound to it.`);
    expect(readBindingFile(den, 1)?.workId).toBe(t2.id);
    expect(readBindingFile(den, 2)).toBeNull();
    const text = await sectionText("active_task", 2);
    expect(text).toContain(NOTICE("One"));
    expect(await sectionText("active_task", 2)).not.toContain("Your previous work item"); // once
  });

  it("the notice's side-effect-free peek leaves the one-shot completed notice for the next real render", async () => {
    const f = add({ kind: "feature", title: "F" });
    const t1 = add({ kind: "task", title: "One", partOf: f.id });
    add({ kind: "task", title: "Two", partOf: f.id });
    bind(1, t1.id, f.id);
    bind(2, t1.id, f.id);
    await run("task_done", { confirm: false }, 1);
    const active = ext.sections!.find((s) => s.name === "active_task")!;
    const peeked = await active.peek!({ wolfDen: den, wolfName: "howler", conversationId: 2 } as any);
    expect(peeked).toContain(NOTICE("One")); // the peek shows it...
    expect(await sectionText("active_task", 2)).toContain(NOTICE("One")); // ...without consuming it
    expect(await sectionText("active_task", 2)).not.toContain("Your previous work item");
  });

  it("a shipper that binds nothing next is told and unbound on ship", async () => {
    const f = add({ kind: "feature", title: "F" });
    const a = add({ kind: "task", title: "A", partOf: f.id });
    add({ kind: "task", title: "B", partOf: f.id });
    bind(1, a.id, f.id);
    const r = await run("task_done", { confirm: false, bindNext: false }, 1);
    expect(r).toContain(`A (${a.id}) is complete; you are no longer bound to it.`);
    expect(readBindingFile(den, 1)).toBeNull();
    expect(await sectionText("active_task", 1)).not.toContain("Your previous work item"); // the result already said it
  });

  it("self-detects a completion that happened outside the wolf", async () => {
    const f = add({ kind: "feature", title: "Feat" });
    const t = add({ kind: "task", title: "Tk", partOf: f.id });
    bind(1, f.id, f.id);
    bind(2, t.id, f.id);
    Object.assign(items.get(f.id)!, { stage: "shipped", archived: true }); // graduated via the console / Work API
    Object.assign(items.get(t.id)!, { stage: "shipped", archived: true });
    expect(await readBoundTask(den)).toBeNull();
    expect(readBindingFile(den, 1)).toBeNull();
    const s1 = await sectionText("active_task", 1);
    expect(s1).toContain(NOTICE("Feat"));
    expect(await sectionText("active_task", 1)).not.toContain("Your previous work item");
    expect(await sectionText("active_task", 2)).toContain(NOTICE("Tk"));
    expect(readBindingFile(den, 2)).toBeNull();
  });

  it("a task shipped elsewhere inside a feature unbinds its holder on next render; a loose shipped task stays bound", async () => {
    const f = add({ kind: "feature", title: "F" });
    const t = add({ kind: "task", title: "In", partOf: f.id, stage: "shipped" });
    const loose = add({ kind: "task", title: "Loose", stage: "shipped" });
    bind(1, t.id, f.id);
    bind(2, loose.id);
    expect(await sectionText("active_task", 1)).toContain(NOTICE("In"));
    expect(readBindingFile(den, 2)?.workId).toBe(loose.id);
  });

  it("observations after unbinding carry no tag", async () => {
    const f = add({ kind: "feature", title: "F" });
    const t = add({ kind: "task", title: "T", partOf: f.id });
    bind(1, t.id, f.id);
    expect((await readBoundTask(den))?.taskId).toBe(t.id);
    Object.assign(items.get(t.id)!, { stage: "shipped", archived: true });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30_000 }); // past the completion cache's TTL
    try {
      expect(await readBoundTask(den)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a shipped loose task: the shipper and every other holder are unbound and told", async () => {
    const loose = add({ kind: "task", title: "Loose" });
    bind(1, loose.id);
    bind(2, loose.id);
    const r = await run("task_done", { confirm: false }, 1);
    expect(r).toContain(`Loose (${loose.id}) is complete; you are no longer bound to it.`);
    expect(readBindingFile(den, 1)).toBeNull();
    expect(readBindingFile(den, 2)).toBeNull();
    expect(await sectionText("active_task", 2)).toContain(NOTICE("Loose"));
  });

  it("self-detection treats a shipped loose task as complete, and never unbinds on a Work error or timeout", async () => {
    const loose = add({ kind: "task", title: "Loose", stage: "shipped" });
    bind(1, loose.id);
    bind(2, "work-missing"); // a 404
    expect(await readBoundTask(den)).toBeNull();
    vi.stubGlobal("fetch", async () => { throw new DOMException("timed out", "TimeoutError"); });
    expect((await readBound({ wolfDen: den, conversationId: 2 }))?.taskId).toBe("work-missing");
    expect(readBindingFile(den, 2)?.workId).toBe("work-missing");
  });

  it("completion lookups are cached for 10 s; shipping through task_done forgets them", async () => {
    const f = add({ kind: "feature", title: "F" });
    const a = add({ kind: "task", title: "A", partOf: f.id });
    bind(1, a.id, f.id);
    let gets = 0;
    const base = fetchImpl;
    vi.stubGlobal("fetch", (u: string | URL, i?: RequestInit) => { if (!i?.method || i.method === "GET") gets++; return base(u, i); });
    await readBoundTask(den);
    const first = gets;
    await readBoundTask(den);
    await readBoundTask(den);
    expect(gets).toBe(first); // no further Work GETs inside the TTL
  });

  it("task_unbind clears a pending completion notice", async () => {
    const live = add({ kind: "task", title: "Live" });
    bind(1, live.id);
    writeUnboundNotice(den, 1, { workId: "work-old", title: "Old", at: "2026-10-27T00:00:00Z" }); // a stale notice left beside a binding
    await run("task_unbind", {}, 1);
    expect(await sectionText("active_task", 1)).not.toContain("Your previous work item");
  });

  it("/task g (the graduation hook) unbinds the invoking conversation too and tells it", async () => {
    bind(1, "work-t", "work-f");
    bind(2, "work-f", "work-f");
    unbindOnGraduation(den, { id: "work-f", title: "Feat", archived: ["work-f", "work-t"] });
    expect(readBindingFile(den, 1)).toBeNull();
    expect(readBindingFile(den, 2)).toBeNull();
    expect(await sectionText("active_task", 1)).toContain(NOTICE("Feat"));
  });

  it("graduation unbinds the feature thread and conversations bound to its tasks, not the caller or others", async () => {
    bind(3, "work-f", "work-f"); // feature thread
    bind(4, "work-t1", "work-f"); // bound to a task of the feature
    bind(5, "work-other", "work-f2");
    bind(6, "work-t2", "work-f"); // the caller
    const gone = unbindCompleted(den, { workIds: ["work-f", "work-t1", "work-t2"], viaFeature: true, title: "Feat", id: "work-f", exceptRoot: 6 });
    expect(gone.sort()).toEqual([3, 4]);
    expect(readBindingFile(den, 6)?.workId).toBe("work-t2");
    expect(readBindingFile(den, 5)?.workId).toBe("work-other");
    expect(await sectionText("active_task", 3)).toContain(NOTICE("Feat"));
  });

  it("a hub-approved graduation forgets the cached completion of the feature and its children, and promotes once", async () => {
    createMemoryExtension({ live: true, engine: { call: async () => { throw new Error("unused"); } } } as never, { wolfDen: den, wolfName: "howler", domains: ["wolfpack"], wolfConfig: {}, env: {} });
    const actions = memoryActionsFor(den)!;
    const promote = vi.fn(async () => {});
    actions.promoteForFeature = promote;
    try {
      const f = add({ kind: "feature", title: "F" });
      const t = add({ kind: "task", title: "T", partOf: f.id });
      bind(1, f.id, f.id);
      bind(2, t.id, f.id);
      expect((await readBoundTask(den))?.taskId).toBe(f.id); // not complete yet: the lookup is now cached
      Object.assign(items.get(f.id)!, { stage: "shipped", archived: true });
      Object.assign(items.get(t.id)!, { stage: "shipped", archived: true });
      await actions.onGraduationApproved!(f.id, [t.id]);
      expect(await readBoundTask(den)).toBeNull(); // re-read, not the cached "open" (no time has passed)
      expect(readBindingFile(den, 2)?.workId).toBe(t.id);
      expect(await readBound({ wolfDen: den, conversationId: 2 })).toBeNull();
      expect(promote).toHaveBeenCalledTimes(1);
      expect(promote).toHaveBeenCalledWith(f.id);
    } finally {
      unregisterMemoryActions(den, actions);
    }
  });

  it("the binding guidance says when unbinding happens", async () => {
    expect(await sectionText("task_tools")).toContain("Completing it (shipping a task, graduating a feature) unbinds you automatically");
  });
});

// Every binding change reaches the SDK focus (decision 0040), whichever tool made it. The focus routes answer `unavailable` until F13,
// so the SDK focus source is the one stand-in here (a spy on WorkClient.focusSource standing in for F13's routes until the SDK
// serves them); the local binding is what the tools read.

describe("binding changes are mirrored to the SDK focus", () => {
  let calls: string[];
  beforeEach(() => {
    calls = [];
    vi.spyOn(WorkClient.prototype, "focusSource").mockReturnValue({
      getFocus: async () => { throw new V1ClientError("unavailable", "needs F13"); },
      setFocus: async (id, f) => { calls.push(`set ${id} ${f.workspace} ${f.itemId}`); return {}; },
      clearFocus: async (id) => { calls.push(`clear ${id}`); return {}; },
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("shipping a task mirrors the auto-bind to the next sibling, and the auto-unbind when there is none", async () => {
    const f = add({ kind: "feature", title: "F" });
    const t1 = add({ kind: "task", title: "One", partOf: f.id });
    const t2 = add({ kind: "task", title: "Two", partOf: f.id });
    add({ kind: "task", title: "Three", partOf: f.id });
    bind(1, t1.id, f.id);
    await run("task_done", { confirm: false }, 1);
    expect(calls).toEqual([`set 1 wolfpack ${t2.id}`]);
    calls.length = 0;
    await run("task_done", { confirm: false, bindNext: false }, 1);
    expect(calls).toEqual(["clear 1"]);
    expect(readBindingFile(den, 1)).toBeNull();
  });

  it("task_bind mirrors the bound item and task_unbind clears the focus", async () => {
    const t = add({ kind: "task", title: "Bound" });
    expect((await run("task_bind", { id: t.id }, 4))).toContain(t.id);
    expect(readBindingFile(den, 4)?.workId).toBe(t.id);
    expect(calls).toEqual([`set 4 wolfpack ${t.id}`]);
    await run("task_unbind", {}, 4);
    expect(readBindingFile(den, 4)).toBeNull();
    expect(calls).toEqual([`set 4 wolfpack ${t.id}`, "clear 4"]);
  });

  it("task_create's default bind mirrors the new item", async () => {
    const out = await run("task_create", { kind: "task", domain: "wolfpack", title: "Fresh", successCriteria: "done" }, 3);
    const id = /work-\d+/.exec(out)![0];
    expect(readBindingFile(den, 3)?.workId).toBe(id);
    expect(calls).toEqual([`set 3 wolfpack ${id}`]);
  });
});
