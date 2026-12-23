/**
 * The graduate routes on a real sandboxed durable wolf (startTestWolf: scripted model, the sandbox's LOCAL fake Work
 * API and KB roots under a temp dir, a stubbed distill/Record engine). Never touches a live Work API or KB.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { takeSnapshot } from "@wolfpack/engine";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { parkExtension, startTestWolf, type TestWolf } from "../../packages/wolfd/src/wolfd/testing/test-wolf.js";
import createMemoryExtension from "./unified.js";
import createTasksExtension from "./unified-tasks.js";
import { graduationActionsFor, registerThreadRunningCheck, unregisterThreadRunningCheck } from "@wolfpack/wolfd/memory";
import { readFocusOfConversation } from "./conversation-binding.js";
import { createFocusStore } from "@wolfpack/memory";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `grad-${p}-`));
let tw: TestWolf | undefined;
/** The stub hub: POST /v1/work/:id/requests answers per `hubMode` (201 files, 409 names the pending one, 500 refuses); everything else goes to the real fetch. */
let hubMode: 201 | 409 | 500 = 201;
let filed: { id: string; auth: string | null; body: any }[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  vi.stubEnv("PI_SUBAGENT_AGENT", "");
  hubMode = 201;
  filed = [];
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url));
    const m = /^\/v1\/work\/([^/]+)\/requests$/.exec(u.pathname);
    if (!m) return realFetch(url, init);
    filed.push({ id: m[1]!, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
    if (hubMode === 201)
      return new Response(
        JSON.stringify({
          request: {
            id: "req-new",
            workId: m[1],
            kind: "graduate",
            requestedBy: { wolf: "testwolf" },
            requestedAt: "2026-01-01T00:00:00.000Z",
            preview: null,
            target: null,
            status: "pending",
          },
        }),
        { status: 201 },
      );
    if (hubMode === 409)
      return new Response(JSON.stringify({ error: { code: "conflict", message: "pending", details: { code: "request_pending", requestId: "req-old" } } }), {
        status: 409,
      });
    return new Response(JSON.stringify({ error: { code: "internal", message: "boom" } }), { status: 500 });
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await tw?.stop();
  tw = undefined;
});

async function devRoot(): Promise<string> {
  const live = tmp("live");
  const work = join(live, "work");
  mkdirSync(join(work, "ledger"), { recursive: true }); // an empty live ledger
  mkdirSync(join(live, "ops"), { recursive: true });
  mkdirSync(join(live, "den"), { recursive: true });
  const dev = join(tmp("dev"), "snap");
  takeSnapshot({ source: { workDir: work, workBaseDir: join(work, "base"), opsDir: join(live, "ops"), denDir: join(live, "den") }, devRoot: dev });
  return dev;
}

/** What the scripted engine does for each model step; tests flip these. */
const behave: {
  workRecordFails: boolean;
  distillCalls: number;
  recordCalls: number;
  featureId: string;
  hold: Promise<void> | null;
  onRecord: (() => void) | null;
} = { workRecordFails: false, distillCalls: 0, recordCalls: 0, featureId: "", hold: null, onRecord: null };

const engine = (): Engine =>
  ({
    call: async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "distill") {
        behave.distillCalls++;
        await behave.hold;
        return schema.parse({
          contributions: [
            {
              slug: "main",
              title: "How caching works",
              summary: "Session lookups are cached.",
              body: `## How\n\nSession lookups are cached for five minutes.\n\n## History\n\n- 2026-10-28: added caching (${behave.featureId})`,
            },
          ],
        });
      }
      if (step === "workRecord") {
        behave.recordCalls++;
        behave.onRecord?.();
        if (behave.workRecordFails) throw new Error("model exploded");
        return schema.parse({ decisions: [], changes: [{ text: "Cached the lookups", from: [] }], findings: [], problems: [] });
      }
      if (step === "classify") return schema.parse({ observations: [] });
      throw new Error(`unexpected step ${step}`);
    },
    usage: { summarize: () => ({}) },
  }) as unknown as Engine;

let opsRoot = "";
function boot(dev: string) {
  const kbBase = tmp("kb");
  return startTestWolf({
    script: [],
    yaml: `sandbox:\n  root: ${dev}\n`,
    hooks: {
      extensions: ({ config, den, env: sandboxEnv }) => {
        // KB_BASE is the live read-only mirror, which a sandbox does not copy: a temp dir stands in.
        const env = { ...sandboxEnv, KB_BASE: kbBase, WOLFPACK_HUB_URL: "http://hub.test", WOLFPACK_HUB_TOKEN: "wolf-token" };
        opsRoot = (env as Record<string, string | undefined>).KB_OPS!;
        const c = { wolfDen: den, wolfName: "testwolf", domains: ["wolfpack"], wolfConfig: { sandbox: config.sandbox }, env };
        const e = engine();
        const tasks = createTasksExtension({ autoShip: true, workLog: "fold", engine: () => e }, c);
        const memory = createMemoryExtension({ ...config.memory, engine: e }, c);
        return [parkExtension, adaptToDurable(memory, { wolfDen: den, wolfName: "testwolf" }), adaptToDurable(tasks, { wolfDen: den, wolfName: "testwolf" })];
      },
    },
  });
}

const api = (t: TestWolf) => ({ endpoint: t.wolf.sandbox!.resolved.workEndpoint, token: t.wolf.sandbox!.env.WORK_TOKEN });
async function work(t: TestWolf, method: string, path: string, body?: unknown): Promise<any> {
  const { endpoint, token } = api(t);
  const res = await fetch(`${endpoint}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}
const item = async (t: TestWolf, id: string) => (await work(t, "GET", `/v1/work/${id}`)).item;

/** A feature with `tasks` tasks, each shipped unless `open` says otherwise. */
async function makeFeature(t: TestWolf, opts: { open?: number; tasks?: number } = {}): Promise<{ feature: string; tasks: string[] }> {
  const feature = (
    await work(t, "POST", "/v1/work", {
      kind: "feature",
      domain: "wolfpack",
      title: "Session caching",
      assignee: "testwolf",
      body: "# Session caching\n\n## Plan\n\nCache it.\n",
    })
  ).id as string;
  const tasks: string[] = [];
  const n = opts.tasks ?? 2;
  for (let i = 0; i < n; i++) {
    const id = (
      await work(t, "POST", "/v1/work", {
        kind: "task",
        domain: "wolfpack",
        title: `Task ${i}`,
        assignee: "testwolf",
        partOf: feature,
        successCriteria: "it works",
      })
    ).id as string;
    tasks.push(id);
    if (i >= (opts.open ?? 0)) await work(t, "PATCH", `/v1/work/${id}`, { stage: "shipped" });
  }
  behave.featureId = feature;
  return { feature, tasks };
}

const inbox = (_t: TestWolf): string[] => {
  const dir = join(opsRoot, "inbox", "testwolf");
  return existsSync(dir) ? readdirSync(dir) : [];
};
const pool = (den: string) => join(den, ".memory", "pool", "observations.jsonl");
const tag = (den: string, work: string, content = "we cached the lookups because of the hot path") => {
  mkdirSync(join(den, ".memory", "pool"), { recursive: true });
  const f = pool(den);
  const row = JSON.stringify({ timestamp: "2026-10-28 10:00", recordedAt: "2026-10-28T10:00:00Z", content, work, feature: work });
  writeFileSync(f, (existsSync(f) ? readFileSync(f, "utf8") : "") + row + "\n");
};
const poolCount = (den: string) => (existsSync(pool(den)) ? readFileSync(pool(den), "utf8").trim().split("\n").filter(Boolean).length : 0);

/** Wait for the item's graduation job to leave `running`. */
async function pollUntil(id: string, timeoutMs = 15_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = await tw!.client.v1.wolves.graduationStatus({ path: { name: "testwolf", id: id } });
    if (s.state !== "running") return s;
    if (Date.now() > until) throw new Error(`graduation of ${id} still running`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const failed = (s: { code: string; message: string }) => Object.assign(new Error(s.message), { code: s.code });
/** Start a preview job and wait for it: the preview, or a rejection with the job's error code. */
async function preview(id: string) {
  await tw!.client.v1.wolves.graduationPreview({ path: { name: "testwolf", id: id } });
  const s = await pollUntil(id);
  if (s.state === "error") throw failed(s);
  if (s.state !== "preview_ready") throw new Error(`unexpected status ${s.state}`);
  return s.preview;
}
/** Start a confirm job and wait for it: the result, or a rejection with the job's error code. */
async function confirm(id: string, token: string) {
  await tw!.client.v1.wolves.graduationConfirm({ path: { name: "testwolf", id: id }, body: { token: token } });
  const s = await pollUntil(id);
  if (s.state === "error") throw failed(s);
  // A confirm that failed leaves the preview valid, so the status offers it again instead of the error.
  if (s.state === "preview_ready") throw Object.assign(new Error("the confirm failed, nothing archived; the preview is still valid"), { code: "engine_error" });
  if (s.state !== "graduated") throw new Error(`unexpected status ${s.state}`);
  return s.result;
}

beforeEach(() => {
  behave.workRecordFails = false;
  behave.distillCalls = 0;
  behave.recordCalls = 0;
  behave.hold = null;
  behave.onRecord = null;
});

// Each test boots its own sandboxed wolf, and the sandbox now spawns hubd's work-server child (about 0.6 s idle, seconds
// under a loaded test queue): 5 s per test is too tight for boot plus the graduation flow.
describe("graduate routes", { timeout: 20_000 }, () => {
  it("a start answers at once with the running job; a second start returns that job, not a second run", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw);
    let release!: () => void;
    behave.hold = new Promise<void>((r) => (release = r));
    const a = await tw.client.v1.wolves.graduationPreview({ path: { name: "testwolf", id: feature } });
    const b = await tw.client.v1.wolves.graduationPreview({ path: { name: "testwolf", id: feature } });
    expect(a).toMatchObject({ kind: "preview", state: "running" });
    expect(b.jobId).toBe(a.jobId);
    expect(await tw.client.v1.wolves.graduationStatus({ path: { name: "testwolf", id: feature } })).toMatchObject({ state: "running", jobId: a.jobId });
    release();
    const done = await pollUntil(feature);
    expect(done).toMatchObject({ state: "preview_ready", jobId: a.jobId });
    expect(behave.distillCalls).toBe(1);
  });

  it("status runs none → running → preview_ready → running (confirm) → graduated", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw);
    expect(await tw.client.v1.wolves.graduationStatus({ path: { name: "testwolf", id: feature } })).toEqual({ state: "none" });
    const p = await preview(feature);
    const ready = await tw.client.v1.wolves.graduationStatus({ path: { name: "testwolf", id: feature } });
    expect(ready).toMatchObject({ state: "preview_ready", preview: { token: p.token } });
    let release!: () => void;
    behave.hold = new Promise<void>((r) => (release = r));
    behave.workRecordFails = false;
    const job = await tw.client.v1.wolves.graduationConfirm({ path: { name: "testwolf", id: feature }, body: { token: p.token } });
    expect(job.kind).toBe("confirm");
    release();
    const done = await pollUntil(feature);
    expect(done).toMatchObject({ state: "graduated", jobId: job.jobId, result: { graduated: false, requestId: "req-new", status: "filed" } });
  });

  it("recovers a finished preview from its token file when wolfd has no job for it (after a restart)", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw);
    // straight through the wolf's graduation actions: the token file exists, wolfd has no job
    const p = await graduationActionsFor(tw.wolf.config.den)!.preview(feature);
    const s = await tw.client.v1.wolves.graduationStatus({ path: { name: "testwolf", id: feature } });
    expect(s).toMatchObject({ state: "preview_ready", preview: { token: p.token, itemId: feature } });
    // and the token confirms
    expect(await confirm(feature, p.token)).toMatchObject({ requestId: "req-new", status: "filed" });
    // an expired token file is not recovered
    const { feature: f2 } = await makeFeature(tw);
    const p2 = await graduationActionsFor(tw.wolf.config.den)!.preview(f2);
    const file = join(tw.wolf.config.den, "tasks", "graduation", `${p2.token}.json`);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), createdAt: new Date(Date.now() - 7 * 3600_000).toISOString() }));
    expect(await tw.client.v1.wolves.graduationStatus({ path: { name: "testwolf", id: f2 } })).toEqual({ state: "none" });
  });

  it("refuses to preview, confirm or read the pending preview while the feature thread is running, files nothing, and works again once idle", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw);
    const den = tw.wolf.config.den;
    const p = await preview(feature);
    let busy: string | undefined = "a turn is in progress";
    const check = (id: string) => (id === feature ? busy : undefined);
    registerThreadRunningCheck(den, check);
    try {
      await expect(preview(feature)).rejects.toMatchObject({ code: "thread_running", message: expect.stringContaining("thread still running") });
      await tw.client.v1.wolves.graduationConfirm({ path: { name: "testwolf", id: feature }, body: { token: p.token } });
      expect(await pollUntil(feature)).toMatchObject({ state: "preview_ready", lastError: { kind: "confirm", code: "thread_running" } });
      expect(filed).toEqual([]);
      expect(existsSync(join(den, "tasks", "graduation", `${p.token}.json`))).toBe(true);
      busy = undefined;
      expect(await confirm(feature, p.token)).toMatchObject({ requestId: "req-new", status: "filed" });
    } finally {
      unregisterThreadRunningCheck(den, check);
    }
  });

  it("a confirm from the feature thread's own turn is allowed, one from elsewhere is refused while that turn runs", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw);
    const den = tw.wolf.config.den;
    const p = await preview(feature);
    const check = (id: string, except?: number) => (id === feature && except !== 7 ? "a turn is in progress" : undefined);
    registerThreadRunningCheck(den, check);
    try {
      const actions = graduationActionsFor(den)!;
      await expect(actions.confirm(feature, p.token)).rejects.toMatchObject({ code: "thread_running" });
      expect(filed).toEqual([]);
      expect(await actions.confirm(feature, p.token, 7)).toMatchObject({ requestId: "req-new", status: "filed" });
    } finally {
      unregisterThreadRunningCheck(den, check);
    }
  });

  it("a thread that becomes busy while the confirm drains is refused before anything ships or is filed", async () => {
    tw = await boot(await devRoot());
    const { feature, tasks } = await makeFeature(tw, { open: 1, tasks: 1 });
    await work(tw, "PATCH", `/v1/work/${tasks[0]}`, { stage: "shipped" });
    const den = tw.wolf.config.den;
    const p = await preview(feature);
    tag(den, tasks[0]!);
    let busy = false;
    const check = (id: string) => (id === feature && busy ? "a turn is in progress" : undefined);
    registerThreadRunningCheck(den, check);
    behave.onRecord = () => {
      busy = true;
    };
    try {
      await expect(graduationActionsFor(den)!.confirm(feature, p.token)).rejects.toMatchObject({ code: "thread_running" });
      expect(filed).toEqual([]);
      expect(existsSync(join(den, "tasks", "graduation", `${p.token}.json`))).toBe(true);
    } finally {
      unregisterThreadRunningCheck(den, check);
    }
  });

  it("a failed job reports its error code in the status, and a new start replaces it", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw, { open: 1 });
    const job = await tw.client.v1.wolves.graduationPreview({ path: { name: "testwolf", id: feature } });
    const s = await pollUntil(feature);
    expect(s).toMatchObject({ state: "error", jobId: job.jobId, kind: "preview", code: "not_ready", message: expect.stringContaining("1 task open") });
    const again = await tw.client.v1.wolves.graduationPreview({ path: { name: "testwolf", id: feature } });
    expect(again.jobId).not.toBe(job.jobId);
  });

  it("a hub that refuses the request fails the confirm with the token kept and nothing written", async () => {
    tw = await boot(await devRoot());
    const { feature, tasks } = await makeFeature(tw);
    const p = await preview(feature);
    hubMode = 500;
    await tw.client.v1.wolves.graduationConfirm({ path: { name: "testwolf", id: feature }, body: { token: p.token } });
    // the preview is still valid, so the status offers it again with the failure
    expect(await pollUntil(feature)).toMatchObject({
      state: "preview_ready",
      preview: { token: p.token },
      lastError: { kind: "confirm", message: expect.stringContaining("boom") },
    });
    expect(existsSync(join(tw.wolf.config.den, "tasks", "graduation", `${p.token}.json`))).toBe(true);
    expect(inbox(tw)).toEqual([]);
    expect((await item(tw, feature)).graduated).toBeFalsy();
    for (const id of [feature, ...tasks]) expect((await item(tw, id)).stage).not.toBe("archived");
    // the hub is back: the same token files the request
    hubMode = 201;
    expect(await confirm(feature, p.token)).toMatchObject({ requestId: "req-new", status: "filed" });
  });

  it("a request already pending answers its id as pending and still uses up the token", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw);
    const p = await preview(feature);
    hubMode = 409;
    expect(await confirm(feature, p.token)).toMatchObject({ requestId: "req-old", status: "pending", graduated: false });
    expect(existsSync(join(tw.wolf.config.den, "tasks", "graduation", `${p.token}.json`))).toBe(false);
  });

  it("a confirm that failed (not stale) falls back to preview_ready from the token file; a stale one stays an error", async () => {
    tw = await boot(await devRoot());
    const den = tw.wolf.config.den;
    const { feature, tasks } = await makeFeature(tw);
    const p = await preview(feature);
    tag(den, tasks[0]!, "a late observation");
    behave.workRecordFails = true;
    await tw.client.v1.wolves.graduationConfirm({ path: { name: "testwolf", id: feature }, body: { token: p.token } });
    // the job's own state is the error, but the preview is still valid: status offers it again
    const s = await pollUntil(feature);
    expect(s).toMatchObject({
      state: "preview_ready",
      preview: { token: p.token },
      lastError: { kind: "confirm", code: "engine_error", message: expect.stringContaining("nothing archived") },
    });
    behave.workRecordFails = false;
    expect(await confirm(feature, p.token)).toMatchObject({ requestId: "req-new", status: "filed" });
    // a stale token: the token file is gone, so the error stays
    const { feature: f2 } = await makeFeature(tw);
    await tw.client.v1.wolves.graduationConfirm({ path: { name: "testwolf", id: f2 }, body: { token: "deadbeef0000" } });
    expect(await pollUntil(f2)).toMatchObject({ state: "error", code: "preview_stale" });
  });

  it("a start of the other kind while a job runs is refused with 409 busy; the same kind returns the running job", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw);
    let release!: () => void;
    behave.hold = new Promise<void>((r) => (release = r));
    const a = await tw.client.v1.wolves.graduationPreview({ path: { name: "testwolf", id: feature } });
    const res = await fetch(`${tw.url}/v1/wolves/testwolf/work/${feature}/graduate/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "deadbeef0000" }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "busy", message: expect.stringContaining("preview"), details: { kind: "preview" } } });
    expect((await tw.client.v1.wolves.graduationPreview({ path: { name: "testwolf", id: feature } })).jobId).toBe(a.jobId);
    release();
    expect(await pollUntil(feature)).toMatchObject({ state: "preview_ready", jobId: a.jobId });
  });

  it("counts the pending observations a graduation would fold, per task, from this wolf's pool only", async () => {
    tw = await boot(await devRoot());
    const den = tw.wolf.config.den;
    const { feature, tasks } = await makeFeature(tw);
    expect(await tw.client.v1.wolves.graduationObservations({ path: { name: "testwolf", id: feature } })).toEqual({ total: 0, byWork: [] });
    tag(den, tasks[0]!);
    tag(den, tasks[0]!, "another");
    tag(den, tasks[1]!);
    tag(den, "work-wolfpack-ZZZZZZZ", "someone else's");
    const c = await tw.client.v1.wolves.graduationObservations({ path: { name: "testwolf", id: feature } });
    expect(c.total).toBe(3);
    expect(c.byWork).toEqual([
      { id: tasks[0], title: "Task 0", count: 2 },
      { id: tasks[1], title: "Task 1", count: 1 },
    ]);
    // counting changes nothing
    expect(poolCount(den)).toBe(4);
  });

  it("preview returns the entries and a token and changes nothing", async () => {
    tw = await boot(await devRoot());
    const { feature, tasks } = await makeFeature(tw);
    const p = await preview(feature);
    expect(p).toMatchObject({ itemId: feature, kind: "feature", title: "Session caching", foldedObservations: 0, readiness: { ready: true } });
    expect(p.token).toMatch(/^[a-f0-9]{12}$/);
    expect(p.contributions).toHaveLength(1);
    expect(p.contributions[0]).toMatchObject({ title: "How caching works", summary: "Session lookups are cached." });
    expect(p.contributions[0]!.body).toContain("cached for five minutes");
    expect(p.archive.map((a) => a.id)).toEqual([feature, ...[...tasks].sort()]); // the hub lists children in id order
    expect(inbox(tw)).toEqual([]);
    expect((await item(tw, feature)).graduated).toBeFalsy();
    expect((await item(tw, feature)).stage).not.toBe("archived");
  });

  it("confirm files a graduate request with the previewed contributions and writes nothing else: the hub graduates on approval", async () => {
    tw = await boot(await devRoot());
    const den = tw.wolf.config.den;
    const { feature, tasks } = await makeFeature(tw);
    const thread = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: feature });
    const cid = Number(
      JSON.parse(readFileSync(join(den, "wolfd", "threads.json"), "utf8")).threads.find((x: { id: string }) => x.id === thread.id).conversationId,
    );
    // a second conversation bound to one of the tasks
    createFocusStore(den).setForConversation(77, { itemId: tasks[0]!, workspace: "wolfpack", since: "now", featureId: feature });
    expect(readFocusOfConversation(den, cid)).toMatchObject({ itemId: feature });

    const p = await preview(feature);
    const r = await confirm(feature, p.token);
    expect(r).toMatchObject({
      graduated: false,
      requestId: "req-new",
      status: "filed",
      entries: [p.contributions[0]!.id],
      lateFolded: 0,
      archived: [],
      closedThreads: [],
    });
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({
      id: feature,
      auth: expect.stringMatching(/^Bearer /),
      body: {
        kind: "graduate",
        preview: { summary: "Session lookups are cached.", contributions: [{ id: p.contributions[0]!.id, title: "How caching works" }] },
      },
    });
    // nothing is sent, graduated, archived, unbound or closed here
    expect(inbox(tw)).toEqual([]);
    expect((await item(tw, feature)).graduated).toBeFalsy();
    for (const id of [feature, ...tasks]) expect((await item(tw, id)).stage).not.toBe("archived");
    expect(readFocusOfConversation(den, cid)).toMatchObject({ itemId: feature });
    expect(readFocusOfConversation(den, 77)).toMatchObject({ itemId: tasks[0] });
    expect((await tw.client.getThread(thread.id)).closed).toBeFalsy();
    // a token works once
    await expect(confirm(feature, p.token)).rejects.toMatchObject({ code: "preview_stale" });
  });

  it("refuses a wrong or expired token and changes nothing", async () => {
    tw = await boot(await devRoot());
    const den = tw.wolf.config.den;
    const a = await makeFeature(tw);
    const pa = await preview(a.feature);
    const b = await makeFeature(tw);
    await expect(confirm(b.feature, pa.token)).rejects.toMatchObject({ code: "preview_stale", message: expect.stringContaining(`for ${a.feature}`) });
    await expect(confirm(a.feature, "deadbeef0000")).rejects.toMatchObject({ code: "preview_stale" });
    const file = join(den, "tasks", "graduation", `${pa.token}.json`);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...stored, createdAt: new Date(Date.now() - 7 * 3600_000).toISOString() }));
    await expect(confirm(a.feature, pa.token)).rejects.toMatchObject({ code: "preview_stale", message: expect.stringContaining("too old") });
    expect(inbox(tw)).toEqual([]);
    expect((await item(tw, a.feature)).graduated).toBeFalsy();
  });

  it("refuses a feature that is not ready, with the reason (409 not_ready)", async () => {
    tw = await boot(await devRoot());
    const { feature } = await makeFeature(tw, { open: 2 });
    await expect(preview(feature)).rejects.toMatchObject({ code: "not_ready", message: expect.stringContaining("2 tasks open") });
    expect(behave.distillCalls).toBe(0);
  });

  it("a drain failure at preview or at confirm leaves nothing archived", async () => {
    tw = await boot(await devRoot());
    const den = tw.wolf.config.den;
    const { feature, tasks } = await makeFeature(tw);
    tag(den, tasks[0]!);
    behave.workRecordFails = true;
    await expect(preview(feature)).rejects.toMatchObject({ code: "engine_error", message: expect.stringContaining("nothing archived") });
    expect(poolCount(den)).toBe(1);

    behave.workRecordFails = false;
    const p = await preview(feature);
    expect(p.foldedObservations).toBe(1);
    expect(poolCount(den)).toBe(0);
    tag(den, tasks[1]!, "a late observation");
    behave.workRecordFails = true;
    await expect(confirm(feature, p.token)).rejects.toMatchObject({ code: "engine_error", message: expect.stringContaining("nothing archived") });
    expect(inbox(tw)).toEqual([]);
    expect((await item(tw, feature)).graduated).toBeFalsy();
    for (const id of [feature, ...tasks]) expect((await item(tw, id)).stage).not.toBe("archived");
    // the preview survives a failed confirm: trying again once the model is back works and includes the late fold
    behave.workRecordFails = false;
    const r = await confirm(feature, p.token);
    expect(r.lateFolded).toBe(1);
    expect(filed).toHaveLength(1);
    expect(inbox(tw)).toEqual([]);
  });

  it("folds pending tagged observations into the Record before distilling", async () => {
    tw = await boot(await devRoot());
    const den = tw.wolf.config.den;
    const { feature, tasks } = await makeFeature(tw);
    tag(den, tasks[0]!);
    tag(den, feature, "feature-level note");
    tag(den, "work-wolfpack-ZZZZZZZ", "someone else's"); // not in scope: stays
    const p = await preview(feature);
    expect(p.foldedObservations).toBe(2);
    expect(poolCount(den)).toBe(1);
    expect(behave.recordCalls).toBeGreaterThan(0);
    expect(behave.distillCalls).toBe(1);
  });

  it("a malformed id or confirm body is invalid_request, an unknown wolf not_found", async () => {
    tw = await boot(await devRoot());
    const post = (path: string, body?: unknown) =>
      fetch(`${tw!.url}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    expect((await post("/v1/wolves/testwolf/work/..%2Fetc/graduate/preview")).status).toBe(400);
    expect((await post("/v1/wolves/testwolf/work/work-wolfpack-AAAAAAA/graduate/confirm", { nope: 1 })).status).toBe(400);
    expect((await post("/v1/wolves/nobody/work/work-wolfpack-AAAAAAA/graduate/preview")).status).toBe(404);
    const get = (path: string) => fetch(`${tw!.url}${path}`);
    expect((await get("/v1/wolves/testwolf/work/..%2Fetc/graduate/status")).status).toBe(400);
    expect((await get("/v1/wolves/testwolf/work/..%2Fetc/graduate/observations")).status).toBe(400);
    expect((await get("/v1/wolves/nobody/work/work-wolfpack-AAAAAAA/graduate/status")).status).toBe(404);
  });
});
