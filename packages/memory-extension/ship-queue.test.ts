// task_done in `memory.workLog: append`: the log is flushed and the item shipped before the reply; the distill into the feature follows on a per-wolf queue.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFocusStore } from "@wolfpack/memory";
import { graduationActionsFor } from "@wolfpack/wolfd/memory";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "@wolfpack/engine";
import createTasksExtension from "./unified-tasks.js";
import { featureWrite, waitForShips } from "./ship-queue.js";

type Item = Record<string, any>;
let items: Map<string, Item>;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
async function fetchImpl(url: string | URL, init: RequestInit = {}) {
  const u = new URL(String(url));
  const m = decodeURIComponent(u.pathname.replace(/^\/v1\/work\/?/, ""));
  const body = init.body ? JSON.parse(String(init.body)) : {};
  if ((init.method ?? "GET") === "GET" && m === "") {
    const ids = u.searchParams.get("ids")?.split(",");
    const partOf = u.searchParams.get("partOf");
    const kind = u.searchParams.get("kind");
    const assignee = u.searchParams.get("assignee");
    return json({
      items: [...items.values()].filter(
        (i) => (!ids || ids.includes(i.id)) && (!partOf || i.partOf === partOf) && (!kind || i.kind === kind) && (!assignee || i.assignee === assignee),
      ),
    });
  }
  const rec = init.method === "POST" ? /^(.+)\/record$/.exec(m) : null;
  if (rec) {
    const t = items.get(rec[1]!)!;
    const rows = (body.lines as Array<{ src: string; kind: string; text: string; ids: string[] }>).map(
      (l) => `- 10:00 [${l.src}\u00b7${l.kind}] ${l.text} <!-- src:${l.ids.join(",")} -->`,
    );
    t.body = `${t.body}${body.group ? `\n\n### ${body.group}\n\n` : "\n"}${rows.join("\n")}`;
    return json({ ok: true, etag: "1.1", added: rows.length });
  }
  if (init.method === "POST" && m.endsWith("/requests")) {
    atRequest = landed();
    const request = { id: "r1", workId: m.split("/")[0], kind: body.kind, requestedBy: { wolf: "howler" }, status: "pending" };
    return json({ request: { ...request, requestedAt: "2026-11-09T10:00:00Z", preview: null, target: null } });
  }
  const it = items.get(m);
  if (!it) return json({ error: { code: "not_found", message: "not found" } }, 404);
  if (init.method === "PATCH") {
    if (body.stage) it.stage = body.stage;
    if (typeof body.body === "string") {
      await patchGate;
      it.body = body.body;
    }
    return json({ item: it });
  }
  return json({ item: it, body: it.body });
}

let den: string;
let distills: string[];
let gate: Promise<void>;
let release: () => void;
const hold = () => (gate = new Promise<void>((r) => (release = r)));
let failFirst: boolean;
let patchGate: Promise<void>;
let atRequest: string[];
const engine = {
  call: async (step: string, _schema: unknown, req: { prompt: string }) => {
    if (step === "workLog") return { lines: [{ kind: "change", text: "did the thing", from: ["o1"] }] };
    if (step !== "workDistill") return { lines: [] };
    distills.push(req.prompt);
    if (failFirst && distills.length === 1) throw new Error("model down");
    await gate;
    return { lines: [{ group: "Changes", text: `distill of ${/work-w-[TUV]/.exec(req.prompt)![0]}` }] };
  },
  usage: { summarize: () => ({}) },
} as unknown as Engine;

const make = (extra: Record<string, unknown> = {}) =>
  createTasksExtension({ engine: () => engine, workLog: "append", ...extra }, {
    wolfDen: den,
    wolfName: "howler",
    domains: ["w"],
    wolfConfig: {},
    capabilities: {},
  } as never);
const call = async (ext: ReturnType<typeof make>, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) =>
  (await ext.tools!.find((t) => t.name === name)!.execute(args, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1, signal } as never))
    .content[0] as { text: string };
const bind = (id: string) => createFocusStore(den).setForConversation(1, { itemId: id, workspace: "w", since: "now", featureId: "work-w-F" });
const featureBody = () => items.get("work-w-F")!.body as string;
const landed = () => [...featureBody().matchAll(/distill of (work-w-\w)/g)].map((m) => m[1]);
const drained = () => waitForShips(den, 4000);
const kbRoots = () => ({ kbRoots: { kbBase: join(den, "kbb"), opsRoot: join(den, "kbo"), denLocal: join(den, "kb") } });
const lastOfFeature = () => (items.get("work-w-U")!.stage = items.get("work-w-V")!.stage = "shipped");

beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "shq-"));
  distills = [];
  failFirst = false;
  gate = patchGate = Promise.resolve();
  atRequest = [];
  const base = {
    domain: "w",
    assignee: "howler",
    container: false,
    dependsOn: [],
    log: [],
    stage: "in_build",
    body: "## Record\n\n- 09:00 [x\u00b7change] a line <!-- src:o0 -->",
  };
  items = new Map(
    [
      {
        ...base,
        id: "work-w-F",
        kind: "feature",
        title: "F",
        partOf: null,
        body: "## Outcomes\n\n<!-- rollup:children -->\n<!-- /rollup:children -->\n\n## Record\n",
      },
      ...["T", "U", "V"].map((n) => ({ ...base, id: `work-w-${n}`, kind: "task", title: n, partOf: "work-w-F" })),
    ].map((i) => [i.id, i as Item]),
  );
  mkdirSync(join(den, ".memory", "pool"), { recursive: true });
  const at = "2026-11-09T10:00:00Z";
  writeFileSync(
    join(den, ".memory", "pool", "observations.jsonl"),
    JSON.stringify({ timestamp: at, recordedAt: at, content: "did the thing", work: "work-w-T", feature: "work-w-F" }) + "\n",
  );
  vi.stubEnv("PI_SUBAGENT_AGENT", "");
  vi.stubEnv("WORK_ENDPOINT", "http://127.0.0.1:1");
  vi.stubEnv("WORK_TOKEN", "t");
  vi.stubGlobal("fetch", fetchImpl);
});
afterEach(async () => {
  release?.();
  await drained();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(den, { recursive: true, force: true });
});

describe("task_done notes", () => {
  it("replies with the log flushed and the next task bound, before the distill", async () => {
    bind("work-w-T");
    hold();
    const reply = await call(make(), "task_done");
    expect(reply.text).toContain("Bound to next: [work-w-U]");
    expect(items.get("work-w-T")!.stage).toBe("shipped");
    expect(items.get("work-w-T")!.body).toContain("did the thing");
    expect(landed()).toEqual([]);
    release();
    await drained();
    expect(landed()).toEqual(["work-w-T"]);
  });

  it("distills several shipped ids after the reply, in ship order, and task_query says so without waiting", async () => {
    bind("work-w-T");
    hold();
    const ext = make();
    expect((await call(ext, "task_done", { ids: ["work-w-U", "work-w-T"], bindNext: false })).text).toContain("Shipped: work-w-T");
    expect(landed()).toEqual([]);
    expect((await call(ext, "task_query", { id: "work-w-F" })).text).toContain("still being written");
    release();
    await drained();
    expect(landed()).toEqual(["work-w-U", "work-w-T"]);
    expect((await call(ext, "task_query", { id: "work-w-F" })).text).not.toContain("still being written");
  });

  it("a hanging distill blocks no tool: feature reads of it warn or refuse, and later distills still run", async () => {
    bind("work-w-T");
    hold();
    const ext = make({ shipWaitMs: 40 });
    await call(ext, "task_done", { id: "work-w-U" });
    gate = Promise.resolve();
    await vi.waitFor(() => expect(distills).toHaveLength(1));
    expect((await call(ext, "task_graduate", { id: "work-w-F" })).text).toContain("Not graduated: notes");
    expect((await call(ext, "task_stage", { id: "work-w-F", to: "shipped" })).text).toContain("Warning: notes");
    await call(ext, "task_done", { id: "work-w-V" });
    await vi.waitFor(() => expect(landed()).toContain("work-w-V"), { timeout: 3000 });
  });

  it("the last task of a feature replies once its record is complete", async () => {
    items.get("work-w-U")!.stage = items.get("work-w-V")!.stage = "shipped";
    bind("work-w-T");
    hold();
    setTimeout(() => release(), 50);
    const reply = await call(make(), "task_done");
    expect(reply.text).toContain("Feature-complete: work-w-F");
    expect(landed()).toEqual(["work-w-T"]);
  });

  it("an aborted turn ends the wait; graduation right after still waits and reads the line", async () => {
    lastOfFeature();
    bind("work-w-T");
    hold();
    const ext = make({ ...kbRoots(), shipWaitMs: 300 });
    const turn = new AbortController();
    setTimeout(() => turn.abort(), 20);
    expect((await call(ext, "task_done", {}, turn.signal)).text).toContain("the wait was aborted");
    expect((await call(ext, "task_graduate", { id: "work-w-F" })).text).toContain("Not graduated: notes");
    release();
    expect((await call(ext, "task_graduate", { id: "work-w-F" })).text).not.toContain("Not graduated: notes");
    expect(landed()).toContain("work-w-T");
  });

  it("the console's graduation preview and confirm wait for queued notes", async () => {
    lastOfFeature();
    bind("work-w-T");
    hold();
    await call(make({ ...kbRoots(), shipWaitMs: 40 }), "task_done", {}, AbortSignal.abort());
    const console_ = graduationActionsFor(den)!;
    await expect(console_.preview("work-w-F")).rejects.toThrow("still being written");
    await expect(console_.confirm("work-w-F", "abc")).rejects.toThrow("still being written");
  });

  it("archiving a feature files the request only once its queued distill has landed", async () => {
    bind("work-w-T");
    hold();
    const ext = make();
    await call(ext, "task_done", { id: "work-w-T", bindNext: false });
    setTimeout(() => release(), 50);
    const reply = await call(ext, "task_stage", { id: "work-w-F", to: "archived" });
    expect(reply.text).toContain("Queued for the owner");
    expect(atRequest).toEqual(["work-w-T"]);
    expect(reply.text).not.toContain("Warning");
    expect(landed()).toEqual(["work-w-T"]);
  });

  it("a body write and a running distill lose neither", async () => {
    bind("work-w-T");
    hold();
    let write!: () => void;
    const ext = make();
    await call(ext, "task_done", { id: "work-w-T", bindNext: false });
    await vi.waitFor(() => expect(distills).toHaveLength(1));
    patchGate = new Promise<void>((r) => (write = r));
    const update = call(ext, "task_update", { id: "work-w-F", body: "the new plan" });
    await new Promise((r) => setTimeout(r, 50));
    release();
    await new Promise((r) => setTimeout(r, 50));
    write();
    await update;
    await drained();
    expect(featureBody()).toContain("the new plan");
    expect(landed()).toEqual(["work-w-T"]);
  });

  it("the final pass loses nothing to a task_update that read the body first", async () => {
    lastOfFeature();
    items.get("work-w-F")!.stage = items.get("work-w-T")!.stage = "shipped";
    const ext = make({ ...kbRoots() });
    let write!: () => void;
    patchGate = new Promise<void>((r) => (write = r));
    const update = call(ext, "task_update", { id: "work-w-F", body: "the new plan" });
    await new Promise((r) => setTimeout(r, 50));
    const graduate = call(ext, "task_graduate", { id: "work-w-F" });
    await new Promise((r) => setTimeout(r, 100));
    write();
    await Promise.all([update, graduate]);
    expect(featureBody()).toContain("the new plan");
    expect(landed().sort()).toEqual(["work-w-T", "work-w-U", "work-w-V"]);
  });

  it("an aborted task_update or task_done stops waiting behind a hung body write; the queued write is still applied", async () => {
    bind("work-w-T");
    let write!: () => void;
    patchGate = new Promise<void>((r) => (write = r));
    const ext = make();
    const first = call(ext, "task_update", { id: "work-w-F", body: "the first plan" });
    await new Promise((r) => setTimeout(r, 50));
    const turn = new AbortController();
    setTimeout(() => turn.abort(), 20);
    expect((await call(ext, "task_update", { id: "work-w-F", body: "the second plan" }, turn.signal)).text).toContain("the wait was aborted");
    expect((await call(ext, "task_done", { id: "work-w-U" }, AbortSignal.abort())).text).toContain("Shipped: work-w-U");
    write();
    await first;
    await vi.waitFor(() => expect(featureBody()).toContain("the second plan"));
  });

  it.each(["archived", "shipped"])("task_stage %s on a task whose distill is running does not distill it again", async (to) => {
    bind("work-w-T");
    hold();
    const ext = make({ shipWaitMs: 40 });
    await call(ext, "task_done", { id: "work-w-T", bindNext: false });
    await vi.waitFor(() => expect(distills).toHaveLength(1));
    expect((await call(ext, "task_stage", { id: "work-w-T", to })).text).toContain("Warning: notes");
    expect(distills).toHaveLength(1);
    release();
    await drained();
    expect(landed()).toEqual(["work-w-T"]);
  });

  it("a feature shipped over a slow distill gets no final pass until graduation", async () => {
    lastOfFeature();
    bind("work-w-T");
    hold();
    const ext = make({ ...kbRoots(), shipWaitMs: 40 });
    await call(ext, "task_done", {}, AbortSignal.abort());
    await vi.waitFor(() => expect(distills).toHaveLength(1));
    const reply = await call(ext, "task_stage", { id: "work-w-F", to: "shipped" });
    expect(reply.text).toContain("Warning: notes");
    expect(distills).toHaveLength(1);
    expect(featureBody()).not.toContain("final-pass:");
    release();
    await drained();
    await call(ext, "task_graduate", { id: "work-w-F" });
    expect(featureBody()).toContain("final-pass:work-w-F");
    expect(landed().filter((id) => id === "work-w-T")).toHaveLength(1);
  });

  it("body writes stacked behind a hanging one still go one at a time", async () => {
    vi.useFakeTimers();
    const started: number[] = [];
    const write = (n: number) => featureWrite(`${den}/w`, 1000, () => (started.push(n), new Promise<void>(() => {})));
    void [write(1), write(2), write(3)];
    await vi.advanceTimersByTimeAsync(1000);
    expect(started).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(started).toEqual([1, 2, 3]);
    vi.useRealTimers();
  });

  it("a sub-agent ships with the distill done before its reply", async () => {
    vi.stubEnv("PI_SUBAGENT_AGENT", "worker");
    await call(make(), "task_done", { id: "work-w-T" });
    expect(landed()).toEqual(["work-w-T"]);
  });
});
