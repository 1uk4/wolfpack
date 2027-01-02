import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFocusOfConversation } from "./conversation-binding.js";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import createTasksExtension, { readBoundTask as readBound } from "./unified-tasks.js";
const LOOSE_CREATE_FOREIGN_WOLF = "a wolf can only create a loose item for itself; only the owner can assign one to another wolf";

// The same task tools on the durable stack: an in-memory Work API behind fetch.
type Item = Record<string, any>;
let items: Map<string, Item>;
let n: number;
const add = (o: Item) => {
  const id = `work-${++n}`;
  items.set(id, {
    id,
    stage: "plan",
    log: [],
    container: false,
    assignee: "howler",
    domain: "wolfpack",
    body: null,
    partOf: null,
    dependsOn: [],
    title: "t",
    kind: "task",
    ...o,
  });
  return items.get(id)!;
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
async function fetchImpl(url: string | URL, init: RequestInit = {}) {
  const u = new URL(String(url));
  const m = u.pathname.replace(/^\/v1\/work\/?/, "");
  const body = init.body ? JSON.parse(String(init.body)) : {};
  if (init.method === "POST" && m === "") {
    if (body.title === "Refused") return json({ error: { code: "forbidden", message: LOOSE_CREATE_FOREIGN_WOLF } }, 403);
    // as the hub: under a real feature the item takes the feature's assignee
    const parent = body.partOf ? items.get(body.partOf) : undefined;
    const inherited = parent && !parent.container ? parent.assignee : undefined;
    const it = add({ ...body, ...(inherited ? { assignee: inherited } : {}) });
    return json({ item: it, ...(inherited && inherited !== body.assignee ? { reassigned: [{ id: it.id, from: body.assignee ?? null, to: inherited }] } : {}) });
  }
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
    if ("moveTo" in body) it.partOf = body.moveTo;
    if (body.link) it.links = [...(it.links ?? []), body.link];
    if (body.unlink) it.links = (it.links ?? []).filter((l: any) => !(l.rel === body.unlink.rel && l.target === body.unlink.target));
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
const run = async (name: string, args: Record<string, unknown> = {}) =>
  (await tool(name).execute(args, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 })).content[0].text;
const sectionText = (name: string) =>
  ext.sections!.find((s) => s.name === name)!.render({ wolfDen: den, wolfName: "howler", conversationId: 1 } as any) as Promise<string>;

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

describe("durable task tools: binding", () => {
  it("has bind, unbind and current; the section says where learning goes while unbound", async () => {
    for (const t of ["task_bind", "task_unbind", "task_query"]) expect(tool(t)).toBeDefined();
    expect(await sectionText("active_task")).toContain(
      "No work item bound: what you learn now goes to den topics, not to a work item. Bind the item you're working on (task_bind).",
    );
    expect(await sectionText("task_tools")).not.toContain("workItem");
    expect(await sectionText("task_tools")).toContain("always write the full `work-<domain>-<id>`");
    expect(await sectionText("task_tools")).toContain("Graduation:\n- Never graduate on your own.");
  });

  it("task_create binds a new task when nothing is bound (feature = a real parent), and not twice", async () => {
    const f = add({ kind: "feature", title: "F" });
    const r = await run("task_create", { kind: "task", domain: "wolfpack", title: "T1", partOf: f.id });
    expect(r).toContain("Bound to it.");
    expect(await readBoundTask(den)).toMatchObject({ taskId: "work-2", featureId: f.id });
    const r2 = await run("task_create", { kind: "task", domain: "wolfpack", title: "T2", partOf: f.id });
    expect(r2).toContain("Not bound: another item is already bound");
    expect((await readBoundTask(den))?.taskId).toBe("work-2");
  });

  it("task_create with items creates each in order, binds nothing, resolves $N parents and keeps earlier items when a later one fails", async () => {
    const r = await run("task_create", {
      items: [
        { kind: "feature", domain: "wolfpack", title: "Feat" },
        { kind: "task", domain: "wolfpack", title: "Child", partOf: "$0", successCriteria: "done" },
        { kind: "task", domain: "nope", title: "Bad" },
        { kind: "task", domain: "wolfpack", title: "Orphan", partOf: "$2" },
      ],
    });
    const lines = r.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("1. Created work-1 Feat");
    expect(lines[1]).toBe("2. Created work-2 Child");
    expect(lines[2]).toBe("3. Error: Not subscribed to domain: nope");
    expect(lines[3]).toMatch(/^4\. Error: /);
    expect(items.get("work-2")!.partOf).toBe("work-1");
    expect(items.size).toBe(2);
    expect(await readBoundTask(den)).toBeNull();
  });

  it("task_link with links adds each link, and remove:true removes them, one reply line per link", async () => {
    const a = add({ kind: "task", title: "A" });
    const b = add({ kind: "task", title: "B" });
    const c = add({ kind: "task", title: "C" });
    const added = await run("task_link", {
      id: a.id,
      links: [
        { rel: "depends_on", target: b.id },
        { rel: "blocks", target: c.id },
      ],
    });
    expect(added.split("\n")).toEqual([`${a.id} depends_on ${b.id}`, `${a.id} blocks ${c.id}`]);
    expect(items.get(a.id)!.links).toEqual([
      { rel: "depends_on", target: b.id },
      { rel: "blocks", target: c.id },
    ]);
    const removed = await run("task_link", { remove: true, links: [{ id: a.id, rel: "depends_on", target: b.id }] });
    expect(removed).toBe(`Removed: ${a.id} depends_on ${b.id}`);
    expect(items.get(a.id)!.links).toEqual([{ rel: "blocks", target: c.id }]);
    expect(ext.tools!.find((t) => t.name === "task_unlink")).toBeUndefined();
  });

  it("task_move with an id moves that item and leaves the binding alone", async () => {
    const f = add({ kind: "feature", title: "F" });
    const a = add({ kind: "task", title: "A" });
    const b = add({ kind: "task", title: "B" });
    await run("task_bind", { id: a.id });
    const before = await readBoundTask(den);
    expect(await run("task_move", { id: b.id, to: f.id })).toContain(`Moved ${b.id} to ${f.id}`);
    expect(items.get(b.id)!.partOf).toBe(f.id);
    expect(items.get(a.id)!.partOf).toBeNull();
    expect(await readBoundTask(den)).toEqual(before);
  });

  it("task_create under a feature takes the feature's assignee and says so, even when another is asked for", async () => {
    const f = add({ kind: "feature", title: "F", assignee: "alpha" });
    const r = await run("task_create", { kind: "task", domain: "wolfpack", title: "T", partOf: f.id, assignee: "sam" });
    expect(r).toContain("; now assigned to alpha");
    expect(r).toContain("the feature's assignee alpha applies, not sam");
    expect(items.get("work-2")!.assignee).toBe("alpha");
  });

  it("task_create for a loose item sends the asked assignee to the hub, and shows a hub refusal as the hub's message", async () => {
    await run("task_create", { kind: "task", domain: "wolfpack", title: "Loose", assignee: "alpha" });
    expect(items.get("work-1")!.assignee).toBe("alpha");
    const refused = await tool("task_create").execute(
      { kind: "task", domain: "wolfpack", title: "Refused", assignee: "alpha" },
      { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 },
    );
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toBe("Failed to create: a wolf can only create a loose item for itself; only the owner can assign one to another wolf");
  });

  it("task_create under another wolf's feature without an assignee says it was assigned, with no override note", async () => {
    const f = add({ kind: "feature", title: "F", assignee: "alpha" });
    const r = await run("task_create", { kind: "task", domain: "wolfpack", title: "T", partOf: f.id });
    expect(r).toContain("; now assigned to alpha");
    expect(r).not.toContain("applies, not");
  });

  it("an Inbox task is bound without a feature (it keeps its own Record)", async () => {
    await run("task_create", { kind: "task", domain: "wolfpack", title: "Stray" }); // the Inbox is a view (F7-10): a task with no parent
    expect((await readBoundTask(den))?.featureId).toBeUndefined();
  });

  it("in_build on an unbound item binds it; heads-up on a non-bound item", async () => {
    const a = add({ kind: "task", title: "A", stage: "approved" });
    const b = add({ kind: "task", title: "B" });
    expect(await run("task_stage", { id: a.id, to: "in_build" })).toContain("bound now");
    expect((await readBoundTask(den))?.taskId).toBe(a.id);
    const r = await run("task_note", { id: b.id, text: "x" });
    expect(r.split("\n").at(-1)).toContain(`Heads-up: you're working on "B" (${b.id}) but the bound item is`);
    expect(r).toContain(`Call task_bind ${b.id} if you're switching.`);
    expect(await run("task_update", { id: b.id, body: "p" })).toContain("Heads-up");
    expect(await run("task_done", { id: b.id, confirm: false })).toContain("Heads-up");
    expect((await readBoundTask(den))?.taskId).toBe(a.id);
  });

  it("task_query lists only open features of a domain when open is set", async () => {
    const f1 = add({ kind: "feature", title: "Open feature" });
    const f2 = add({ kind: "feature", title: "Done feature", stage: "shipped" });
    const out = await run("task_query", { domain: "wolfpack", kind: "feature", open: true });
    expect(out).toContain(f1.id);
    expect(out).not.toContain(f2.id);
  });

  it("unbind clears, current reports it", async () => {
    const a = add({ kind: "task", title: "A" });
    await run("task_bind", { id: a.id });
    expect(await run("task_query", { current: true })).toContain(`ID: ${a.id}`);
    await run("task_unbind");
    expect(await run("task_query", { current: true })).toBe("No task currently bound.");
    expect(await readBoundTask(den)).toBeNull();
    expect(readFocusOfConversation(den, 1)).toBeNull();
  });
});

describe("durable task tools: Outcomes on ship", () => {
  it("task_done folds the shipped task into its feature's ## Outcomes; a task with no parent (the Inbox view) gets none", async () => {
    const f = add({ kind: "feature", title: "F", body: "# F\n\n## Plan\n\nkeep\n" });
    const t = add({ kind: "task", title: "Do it", partOf: f.id, updated: "2026-10-22T09:00:00Z" });
    await run("task_bind", { id: t.id });
    await run("task_done", { confirm: false });
    expect(items.get(f.id)!.body).toMatch(/^# F\n\n## Plan\n\nkeep\n\n## Outcomes\n[\s\S]*- Do it, shipped 2026-10-22/);

    const s = add({ kind: "task", title: "Stray" });
    await run("task_stage", { id: s.id, to: "shipped" });
    expect([...items.values()].filter((i) => i.id !== f.id && String(i.body ?? "").includes("## Outcomes"))).toEqual([]);
  });
});

describe("durable task tools: subagent sessions (PI_SUBAGENT_AGENT)", () => {
  it("no binding context or rules, no auto-bind, no heads-up; task_bind / task_unbind refuse", async () => {
    const mine = add({ kind: "task", title: "Mine" });
    await run("task_bind", { id: mine.id });
    expect((await readBoundTask(den))?.taskId).toBe(mine.id);

    vi.stubEnv("PI_SUBAGENT_AGENT", "worker");
    const sub = createTasksExtension({}, { wolfDen: den, wolfName: "howler", domains: ["wolfpack"], wolfConfig: {} });
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      sub.tools!.find((t) => t.name === name)!.execute(args, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 });
    const section = (name: string) =>
      sub.sections!.find((s) => s.name === name)!.render({ wolfDen: den, wolfName: "howler", conversationId: 1 } as any) as Promise<string>;

    expect(await section("active_task")).toBe("");
    expect(await section("task_tools")).not.toContain("Work item binding");
    expect(await section("task_tools")).toContain("always write the full `work-<domain>-<id>`"); // a subagent child gets the work-id rule too
    expect(await section("task_tools")).not.toContain("Graduation:");
    for (const [tool, args] of [
      ["task_bind", { id: mine.id }],
      ["task_unbind", {}],
    ] as const) {
      const r = await call(tool, args);
      expect(r.isError, tool).toBe(true);
      expect(r.content[0].text).toBe("Subagents don't bind: the orchestrator owns the binding.");
    }
    const created = (await call("task_create", { kind: "task", domain: "wolfpack", title: "Sub task" })).content[0].text as string;
    expect(created).not.toMatch(/Bound to it|Not bound/);
    const other = add({ kind: "task", title: "Other", stage: "approved" });
    expect((await call("task_stage", { id: other.id, to: "in_build" })).content[0].text).toBe(`${other.id} → in_build`);
    const noted = (await call("task_note", { id: other.id, text: "x" })).content[0].text as string;
    expect(noted).not.toContain("Heads-up");
    expect(other.log.at(-1).text).toBe("x");
    // the orchestrator's binding is untouched
    expect((await readBoundTask(den))?.taskId).toBe(mine.id);
  });
});

describe("durable task tools: finishing the last task stays bound until graduated", () => {
  const readyLine =
    "Bound to F — all tasks done, ready to graduate (the console's Graduate button, or task_graduate). Follow-up discussion goes to its Record.";

  it("the last task of a feature: bound to the FEATURE (work = feature = its id), ready label in the context, reply ends with it", async () => {
    const f = add({ kind: "feature", title: "F", body: "# F\n\n## Plan\n\nx\n" });
    const t1 = add({ kind: "task", title: "T1", partOf: f.id });
    const t2 = add({ kind: "task", title: "T2", partOf: f.id });
    await run("task_bind", { id: t1.id });
    expect(await run("task_done", { confirm: false })).toContain(`Bound to next: [${t2.id}]`);
    const last = await run("task_done", { confirm: false });
    expect(last.split("\n").at(-1)).toBe("Bound to F (all tasks done — ready to graduate)");
    expect(last).toContain("Make ONE light offer to graduate it");
    expect(await readBoundTask(den)).toEqual({ taskId: f.id, featureId: f.id });
    // the section is a stable header; the ready label and stage live in task_query current
    expect(await sectionText("active_task")).toContain("**Feature:** [");
    expect(await sectionText("active_task")).not.toContain(readyLine);
    expect(await run("task_query", { current: true })).toContain(readyLine);
    // task_done does not ship the feature
    const again = await tool("task_done").execute({ confirm: false }, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 });
    expect(again.isError).toBe(true);
    expect(items.get(f.id)!.stage).not.toBe("shipped");
    // a task added later: the binding stays
    add({ kind: "task", title: "Late", partOf: f.id });
    expect((await readBoundTask(den))?.taskId).toBe(f.id);
  });

  it("a lone Inbox task is complete when shipped: the shipper is unbound and told, graduating stays the owner's call", async () => {
    const s = add({ kind: "task", title: "Stray" });
    add({ kind: "task", title: "Another stray" });
    await run("task_bind", { id: s.id });
    const r = await run("task_done", { confirm: false });
    expect(r).toContain(`Stray (${s.id}) is complete; you are no longer bound to it.`);
    expect(r).toContain("ready to graduate on its own");
    expect(r).not.toContain("Bound to next");
    expect(await readBoundTask(den)).toBeNull();
  });
});

describe("durable task tools: binding defaults and rebinds", () => {
  it("binds only one of several tasks created at the same time", async () => {
    const replies = await Promise.all(["A", "B", "C"].map((title) => run("task_create", { kind: "task", domain: "wolfpack", title })));
    expect(replies.filter((r) => r.includes("Bound to it."))).toHaveLength(1);
    expect(replies.filter((r) => r.includes("Not bound: another item is already bound"))).toHaveLength(2);
  });

  it("after a rebind, task_stage without an id acts on the new item and the heads-up names the right ones", async () => {
    const a = add({ kind: "task", title: "First" });
    const b = add({ kind: "task", title: "Second" });
    await run("task_bind", { id: a.id });
    await run("task_bind", { id: b.id });
    const r = await run("task_stage", { to: "approved" });
    expect(items.get(b.id)!.stage).toBe("approved");
    expect(items.get(a.id)!.stage).toBe("plan");
    expect(r).not.toContain("Heads-up");
    expect(await run("task_note", { id: a.id, text: "x" })).toContain(`you're working on "First" (${a.id}) but the bound item is "Second" (${b.id})`);
  });
});

describe("durable task tools: the Active Task section is a stable header", () => {
  const settle = async (): Promise<string> => {
    await sectionText("active_task"); // first render fills the cache behind the scenes
    await new Promise((r) => setTimeout(r, 50));
    return sectionText("active_task");
  };

  it("is byte-identical across task_note, task_stage and a Record update, and says to call task_query {current: true}", async () => {
    const f = add({ kind: "feature", title: "F", successCriteria: "it works", body: "# F\n\n## Plan\n\nx\n" });
    const t1 = add({ kind: "task", title: "T1", partOf: f.id });
    add({ kind: "task", title: "T2", partOf: f.id });
    await run("task_bind", { id: t1.id });
    const before = await settle();
    expect(before).toContain(`**Task:** [${t1.id}] T1 (kind: task)`);
    expect(before).toContain(`[${f.id}] F`);
    expect(before).toContain("Call task_query {current: true} for the plan, notes and current stage.");
    expect(before).not.toContain("Stage:");
    expect(before).not.toContain("Working Document");

    await run("task_note", { text: "a note" });
    await run("task_stage", { stage: "in_build" });
    items.get(t1.id)!.body = "# T1\n\n## Record\n\nnew fact\n";
    items.get(f.id)!.body = "# F\n\n## Record\n\nfeature fact\n";
    await new Promise((r) => setTimeout(r, 20));
    await sectionText("active_task"); // schedules a refresh
    expect(await settle()).toBe(before);

    // task_query current has the volatile state in full
    const current = await run("task_query", { current: true });
    expect(current).toContain("in_build");
    expect(current).toContain("new fact");
  });

  it("changes on bind, unbind and rebind", async () => {
    const f = add({ kind: "feature", title: "F" });
    const t1 = add({ kind: "task", title: "T1", partOf: f.id });
    const t2 = add({ kind: "task", title: "T2", partOf: f.id });
    await run("task_bind", { id: t1.id });
    const a = await settle();
    await run("task_bind", { id: t2.id });
    const b = await settle();
    expect(b).not.toBe(a);
    expect(b).toContain(`[${t2.id}] T2`);
    await run("task_unbind", {});
    expect(await sectionText("active_task")).not.toContain("T2");
  });
});
