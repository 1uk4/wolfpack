/**
 * F7-9: the graduation job on the hub. Preview is a 202 job (one at a time, model call off the write queue, per-graduation cost cap), confirm files the approval
 * or graduates directly, status and observations are read routes, and the assignee's busy thread refuses with 409 assignee_busy. A fake engine and a fake
 * machine (playing workerd) stand in for the network.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { contentHash } from "@wolfpack/kb-store/shared";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { Engine } from "@wolfpack/engine";
import { createWork } from "@wolfpack/kb-store/client";
import { applyOps, workRecordHash } from "../work/work-writes.js";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../../server.js";
import { contributionsDir, hubRoots } from "../../ports/layout.js";
import { FIXTURE_DOMAIN } from "../../testing/fixture.js";
import { bearer, wolfCast } from "../../testing/tokens.js";
import { createTokenStore } from "../auth/auth.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const w of sockets.splice(0)) w.terminate();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually<T>(cond: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + 5000;
  for (;;) {
    const v = await cond();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(15);
  }
}

/** A distill answer for the work item named in the prompt. */
const answerFor = (prompt: string) => {
  const id = /WORK ID: (\S+)/.exec(prompt)![1]!;
  return {
    contributions: [
      {
        slug: "howto",
        title: "How alpha does it",
        summary: "Alpha ships it with one command.",
        body: `## How\n\nOne command.\n\n## History\n\n- 2026-12-03: shipped the one-command path, because it is simpler (${id})`,
      },
    ],
  };
};

/** A fake engine: counts calls in flight, can hold a call open, and reports a cost per call. */
function fakeEngine(o: { costUsd?: number } = {}) {
  const records: { costUsd?: number; inputTokens?: number; outputTokens?: number }[] = [];
  const state = {
    steps: [] as string[],
    prompts: [] as string[],
    tidyReply: undefined as unknown,
    inFlight: 0,
    maxInFlight: 0,
    calls: 0,
    hold: undefined as Promise<void> | undefined,
    entered: undefined as (() => void) | undefined,
  };
  const engine = {
    usage: { getRecords: () => records, summarize: () => ({}) },
    async call(step: string, schema: { parse: (v: unknown) => unknown }, opts: { prompt: string }) {
      state.steps.push(step);
      state.prompts.push(opts.prompt);
      if (step === "workTidy") {
        records.push({ costUsd: o.costUsd ?? 0.01, inputTokens: 100, outputTokens: 20 });
        return schema.parse(state.tidyReply ?? { lines: [] });
      }
      state.calls++;
      state.inFlight++;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      state.entered?.();
      try {
        if (state.hold) await state.hold;
        records.push({ costUsd: o.costUsd ?? 0.01, inputTokens: 200, outputTokens: 50 });
        return schema.parse(answerFor(opts.prompt));
      } finally {
        state.inFlight--;
      }
    },
  } as unknown as Engine;
  return { engine, state };
}

async function setup(o: { cost?: number; ttlMs?: number; busyTimeoutMs?: number; maxQueued?: number; sweeping?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-grad-"));
  tmp.push(dir);
  const roots = hubRoots(dir);
  const fake = fakeEngine({ costUsd: o.cost });
  const archive = { fail: 0 };
  const hub = await createHubServer({
    archiveItem: (r, id) => {
      if (archive.fail > 0) {
        archive.fail--;
        throw new Error("disk full");
      }
      applyOps(r, id, [{ op: "archive" }]);
    },
    dataDir: dir,
    authPollMs: 30,
    commandTimeoutMs: o.busyTimeoutMs,
    graduationPreviewTtlMs: o.ttlMs,
    graduationMaxQueued: o.maxQueued,
    pendingPromoteRetryMs: 0,
    curator: o.sweeping
      ? {
          enabled: true,
          pollMs: 0,
          closeWaitMs: 50,
          createEngine: () => fake.engine,
          getEmbedder: () => ({ embed: async () => [1, 0, 0], shouldCompact: () => false, compact: () => 0 }) as never,
        }
      : { enabled: false, createEngine: () => fake.engine },
  });
  servers.push(hub);
  const cast = await wolfCast(hub, ["alpha", "ranger"], FIXTURE_DOMAIN);
  const json = { "Content-Type": "application/json" };
  /** A loose shipped task assigned to alpha: ready to graduate on its own. */
  const item = (title = "ship it") =>
    createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title, assignee: "alpha", stage: "shipped", successCriteria: "it ships" } as never).id as string;
  const call = (who: Record<string, string>, method: string, id: string, path = "", body?: unknown) =>
    fetch(`${hub.url}/v1/work/${id}/graduation${path}`, { method, headers: { ...json, ...who }, body: body === undefined ? undefined : JSON.stringify(body) });
  const status = async (id: string) => (await (await call(cast.operator, "GET", id)).json()) as any;
  const ready = (id: string) =>
    eventually(async () => {
      const s = await status(id);
      return s.state === "preview_ready" || s.state === "error" ? s : undefined;
    }, "job finished");
  /** A fake workerd on alpha's host: answers graduation.busy with `busy`. */
  async function machine(initial: boolean | "silent", promote: "started" | "failed" | "silent" = "started") {
    let busy = initial;
    const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: cast.wolves.alpha!.Authorization! } });
    sockets.push(ws);
    const frames: LinkFrame[] = [];
    ws.on("message", (d) => {
      const p = parseLinkFrame(d.toString());
      if (!p.ok) return;
      frames.push(p.frame);
      if (p.frame.t === "cmd" && p.frame.kind === "graduation.busy" && busy !== "silent")
        ws.send(JSON.stringify({ t: "cmd.result", id: p.frame.id, ok: true, data: { busy, ...(busy ? { reason: "a turn is in progress" } : {}) } }));
      if (p.frame.t === "cmd" && p.frame.kind === "graduation.promote" && promote !== "silent")
        ws.send(JSON.stringify({ t: "cmd.result", id: p.frame.id, ok: true, data: { status: promote } }));
    });
    await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
    ws.send(
      JSON.stringify({
        t: "hello",
        v: LINK_PROTOCOL_VERSION,
        hostId: "h-alpha",
        laptop: false,
        wolves: [{ name: "alpha", domains: [FIXTURE_DOMAIN] }],
        kbRevisions: {},
        commands: ["graduation.busy", "graduation.promote", "observations.flush"],
      }),
    );
    await eventually(() => frames.some((f) => f.t === "welcome"), "welcome");
    return {
      setBusy: (b: boolean) => {
        busy = b;
      },
      drop: () => new Promise<void>((r) => (ws.once("close", () => r()), ws.close())),
      cmds: () => frames.filter((f) => f.t === "cmd") as Extract<LinkFrame, { t: "cmd" }>[],
    };
  }
  const laneFiles = () => {
    try {
      return readdirSync(join(dir, "kb", "ops", "contributions")).flatMap((w) => readdirSync(join(dir, "kb", "ops", "contributions", w)));
    } catch {
      return [];
    }
  };
  return { archive, hub, dir, roots, cast, item, call, status, ready, machine, fake, laneFiles };
}

describe("graduation job on the hub", () => {
  it("preview answers 202 {jobId} at once and the job ends as a stored preview with an expiry", async () => {
    const s = await setup();
    const id = s.item();
    const res = await s.call(s.cast.operator, "POST", id, "/preview", {});
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: string };
    expect(jobId).toMatch(/\S+/);
    const done = await s.ready(id);
    expect(done).toMatchObject({ state: "preview_ready", jobId, preview: { itemId: id, contributions: [{ title: "How alpha does it" }] } });
    expect(Date.parse(done.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("the model call does not hold the write queue: a work write lands while the model call is still open", async () => {
    const s = await setup();
    const id = s.item();
    let release!: () => void;
    s.fake.state.hold = new Promise<void>((r) => (release = r));
    const entered = new Promise<void>((r) => (s.fake.state.entered = r));
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    await entered;
    const other = await fetch(`${s.hub.url}/v1/work`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...s.cast.operator },
      body: JSON.stringify({ kind: "task", workspace: FIXTURE_DOMAIN, domain: FIXTURE_DOMAIN, title: "written during the model call", assignee: "ranger" }),
    });
    expect(other.status).toBeLessThan(300);
    expect((await s.status(id)).state).toBe("running");
    release();
    expect((await s.ready(id)).state).toBe("preview_ready");
  });

  it("jobs run one at a time: a second item's model call waits for the first to finish", async () => {
    const s = await setup();
    const a = s.item("first");
    const b = s.item("second");
    let release!: () => void;
    s.fake.state.hold = new Promise<void>((r) => (release = r));
    await s.call(s.cast.operator, "POST", a, "/preview", {});
    await s.call(s.cast.operator, "POST", b, "/preview", {});
    await eventually(() => s.fake.state.calls >= 1, "first call");
    await sleep(150);
    expect(s.fake.state.calls).toBe(1);
    release();
    await s.ready(a);
    await s.ready(b);
    expect(s.fake.state.maxInFlight).toBe(1);
    expect(s.fake.state.calls).toBe(2);
  });

  it("a preview that cannot pause a still-running sweep ends as a retryable busy error, not engine_error", async () => {
    const s = await setup({ sweeping: true });
    const id = s.item();
    const laneDir = contributionsDir(s.dir, "alpha");
    mkdirSync(laneDir, { recursive: true });
    const body = "# Title\n\nbody";
    writeFileSync(
      join(laneDir, "topic-1-aaaaaaaaa1.md"),
      `---\nfrom: alpha\nden_topic_id: topic-1\ncontent_hash: ${contentHash(body)}\nprev_hash: null\ndomain_hint: ${FIXTURE_DOMAIN}\n---\n\n${body}\n`,
    );
    let release!: () => void;
    s.fake.state.hold = new Promise<void>((r) => (release = r));
    const entered = new Promise<void>((r) => (s.fake.state.entered = r));
    const tick = s.hub.runCuratorOnce();
    await entered;
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    expect(done).toMatchObject({ state: "error", kind: "preview", code: "busy" });
    expect(done.message).toContain("preview again shortly");
    release();
    await tick;
  });

  it("a graduation over its maxCostUsd ends as a cost_cap_exceeded error and stores no preview", async () => {
    const s = await setup({ cost: 0.5 });
    const patch = await fetch(`${s.hub.url}/v1/kb/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...s.cast.operator },
      body: JSON.stringify({ graduation: { maxCostUsd: 0.25 } }),
    });
    expect(patch.status).toBe(200);
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    expect(await s.ready(id)).toMatchObject({ state: "error", kind: "preview", code: "cost_cap_exceeded" });
    expect((await s.call(s.cast.operator, "POST", id, "/confirm", { token: "abc" })).status).toBe(409);
  });

  it("409 assignee_busy while the assignee's machine says its live thread is running", async () => {
    const s = await setup();
    const m = await s.machine(true);
    const id = s.item();
    const res = await s.call(s.cast.operator, "POST", id, "/preview", {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "assignee_busy" } });
    expect(m.cmds()[0]).toMatchObject({ kind: "graduation.busy", args: { workId: id, wolf: "alpha" } });
    expect(s.fake.state.calls).toBe(0);
  });

  it("knowledge off: the preview is refused 409 knowledge_disabled before any model call and stores nothing", async () => {
    const s = await setup();
    const id = s.item();
    const patch = await fetch(`${s.hub.url}/v1/kb/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...s.cast.operator },
      body: JSON.stringify({ knowledge: { enabled: false } }),
    });
    expect(patch.status).toBe(200);
    const res = await s.call(s.cast.operator, "POST", id, "/preview", {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "knowledge_disabled" } });
    await sleep(100);
    expect(s.fake.state.steps).toEqual([]); // no tidy and no distill call
    expect((await s.status(id)).state).toBe("none");
  });

  it("an offline or silent machine is not busy: the preview runs and the status carries a warning", async () => {
    const s = await setup({ busyTimeoutMs: 150 });
    const id = s.item();
    const offline = await s.call(s.cast.operator, "POST", id, "/preview", {});
    expect(offline.status).toBe(202);
    expect(((await s.ready(id)) as any).warnings?.[0]).toMatch(/offline/);
    await s.machine("silent");
    const id2 = s.item("again");
    expect((await s.call(s.cast.operator, "POST", id2, "/preview", {})).status).toBe(202);
    expect(((await s.ready(id2)) as any).warnings?.[0]).toMatch(/did not answer/);
  });

  it("the owner confirming a ready preview graduates at once: the set reaches the lane, the item is graduated and archived", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const res = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: "graduated", result: { graduated: true } });
    const item = (await (await fetch(`${s.hub.url}/v1/work/${id}`, { headers: s.cast.operator })).json()) as {
      item?: { graduated?: unknown; archived?: boolean };
      graduated?: unknown;
      archived?: boolean;
    };
    const it = item.item ?? item;
    expect(it.graduated).toBeTruthy();
    expect(it.archived).toBe(true);
    expect(s.laneFiles().length).toBe(1);
  });

  it("the assignee wolf confirming files one approval request carrying the preview; nothing is graduated until the owner approves", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.wolves.alpha!, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const res = await s.call(s.cast.wolves.alpha!, "POST", id, "/confirm", { token: done.preview.token });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { state: string; result: { graduated: boolean; requestId: string; status: string } };
    expect(body).toMatchObject({ state: "graduated", result: { graduated: false, status: "filed" } });
    const reqs = (await (await fetch(`${s.hub.url}/v1/work/requests?status=pending`, { headers: s.cast.operator })).json()) as {
      requests: { id: string; kind: string; preview: { contributions: unknown[]; previewId?: string } }[];
    };
    expect(reqs.requests).toHaveLength(1);
    expect(reqs.requests[0]).toMatchObject({ id: body.result.requestId, kind: "graduate", preview: { previewId: done.jobId } });
    expect(s.laneFiles()).toEqual([]);
  });

  it("with the workspace gate `none` the assignee wolf's confirm graduates directly", async () => {
    const s = await setup();
    const gate = await fetch(`${s.hub.url}/v1/workspaces/${FIXTURE_DOMAIN}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...s.cast.operator },
      body: JSON.stringify({ settings: { gates: { graduate: "none", archive: "owner", reassign: "owner" } } }),
    });
    expect(gate.status).toBe(200);
    const id = s.item();
    await s.call(s.cast.wolves.alpha!, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const res = await s.call(s.cast.wolves.alpha!, "POST", id, "/confirm", { token: done.preview.token });
    expect(await res.json()).toMatchObject({ state: "graduated", result: { graduated: true } });
    expect(s.laneFiles().length).toBe(1);
  });

  it("a wolf that is not the assignee is refused on preview and confirm, and a wolf cannot graduate now (owner only)", async () => {
    const s = await setup();
    const id = s.item();
    expect((await s.call(s.cast.wolves.ranger!, "POST", id, "/preview", {})).status).toBe(403);
    await s.call(s.cast.wolves.alpha!, "POST", id, "/preview", {});
    const done = await s.ready(id);
    expect((await s.call(s.cast.wolves.ranger!, "POST", id, "/confirm", { token: done.preview.token })).status).toBe(403);
    expect((await s.call(s.cast.wolves.alpha!, "POST", id, "")).status).toBe(403);
    expect(s.laneFiles()).toEqual([]);
  });

  it("a paired console device that is not an owner is refused on preview and confirm, and nothing is graduated", async () => {
    const s = await setup();
    const store = createTokenStore(s.dir);
    const device = bearer(store.redeem(store.mintPairingCode({ kind: "console" }).code, "phone", "console").token);
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    expect((await s.call(device, "POST", id, "/preview", {})).status).toBe(403);
    expect((await s.call(device, "POST", id, "/confirm", { token: done.preview.token })).status).toBe(403);
    expect(s.laneFiles()).toEqual([]);
    expect((await s.status(id)).state).toBe("preview_ready");
  });

  it("two concurrent confirms of one preview: one graduates, the other is refused 409 preview_stale", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const [a, b] = await Promise.all([1, 2].map(() => s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token })));
    expect([a!.status, b!.status].sort()).toEqual([200, 409]);
    expect(s.laneFiles().length).toBe(1);
  });

  it("a confirm after the item was graduated (the job row still says preview_ready) is refused 409 preview_stale", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const direct = await fetch(`${s.hub.url}/v1/work/${id}/graduation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...s.cast.operator },
      body: JSON.stringify({ contributions: [{ id: "howto", slug: "howto", title: "Howto", summary: "s", body: "## How\n\nx" }] }),
    });
    expect(direct.status).toBe(200);
    const res = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "preview_stale" } });
  });

  it("a confirm after a half-finished graduation (graduated, never archived) resumes: archives, sends nothing, the job ends graduated", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    // the half-finished state: marked graduated, not archived
    expect(
      (await fetch(`${s.hub.url}/v1/work/${id}/graduate`, { method: "POST", headers: { "Content-Type": "application/json", ...s.cast.operator } })).status,
    ).toBe(200);
    const res = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(res.status).toBe(200);
    expect((await s.status(id)).state).toBe("graduated");
    expect(s.laneFiles()).toEqual([]);
    const item = ((await (await fetch(`${s.hub.url}/v1/work/${id}`, { headers: s.cast.operator })).json()) as { item: { archived?: boolean } }).item;
    expect(item.archived).toBe(true);
  });

  const archivedOf = async (s: Awaited<ReturnType<typeof setup>>, id: string) =>
    ((await (await fetch(`${s.hub.url}/v1/work/${id}`, { headers: s.cast.operator })).json()) as { item: { archived?: boolean } }).item.archived === true;

  it("a confirm whose archive fails keeps the preview; the second confirm archives without sending again", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    s.archive.fail = 2; // the attempt and its one retry
    const first = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(first.status).toBeGreaterThanOrEqual(500);
    expect(await s.status(id)).toMatchObject({ state: "error", kind: "confirm" });
    expect(s.laneFiles().length).toBe(1);
    const second = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(second.status).toBe(200);
    expect(s.laneFiles().length).toBe(1);
    expect(await archivedOf(s, id)).toBe(true);
    expect((await s.status(id)).state).toBe("graduated");
  });

  it("one transient archive failure is retried once and the item ends archived", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    s.archive.fail = 1;
    expect((await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token })).status).toBe(200);
    expect(await archivedOf(s, id)).toBe(true);
  });

  it("approving a filed graduate request settles the job row as graduated, not preview_ready", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.wolves.alpha!, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const filed = (await (await s.call(s.cast.wolves.alpha!, "POST", id, "/confirm", { token: done.preview.token })).json()) as {
      result: { requestId: string };
    };
    expect((await fetch(`${s.hub.url}/v1/work/requests/${filed.result.requestId}/approve`, { method: "POST", headers: s.cast.operator })).status).toBe(200);
    expect(["graduated", "none"]).toContain((await s.status(id)).state);
  });

  it("an approve whose archive fails can be approved again: it resumes, archives, and sends nothing twice", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.wolves.alpha!, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const filed = (await (await s.call(s.cast.wolves.alpha!, "POST", id, "/confirm", { token: done.preview.token })).json()) as {
      result: { requestId: string };
    };
    const approve = () => fetch(`${s.hub.url}/v1/work/requests/${filed.result.requestId}/approve`, { method: "POST", headers: s.cast.operator });
    s.archive.fail = 2;
    expect((await approve()).status).toBeGreaterThanOrEqual(400);
    expect(s.laneFiles().length).toBe(1);
    expect((await approve()).status).toBe(200);
    expect(s.laneFiles().length).toBe(1);
    expect(await archivedOf(s, id)).toBe(true);
  });

  it("a direct graduate leaves no preview_ready row behind", async () => {
    const s = await setup();
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    await s.ready(id);
    const direct = await fetch(`${s.hub.url}/v1/work/${id}/graduate-direct`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...s.cast.operator },
      body: JSON.stringify({
        contributions: [{ id: "howto", title: "Howto", summary: "s", body: "## How\n\nx", initiative: false, history: [] }],
        via: "work",
      }),
    });
    expect(direct.status).toBe(200);
    expect((await s.status(id)).state).toBe("none");
  });

  it("six previews started at once all queue and complete: none is refused rate_limited", async () => {
    const s = await setup();
    const ids = ["a", "b", "c", "d", "e", "f"].map((n) => s.item(n));
    let release!: () => void;
    s.fake.state.hold = new Promise<void>((r) => (release = r));
    const started = [];
    for (const id of ids) started.push((await s.call(s.cast.operator, "POST", id, "/preview", {})).status);
    expect(started).toEqual([202, 202, 202, 202, 202, 202]);
    release();
    for (const id of ids) expect((await s.ready(id)).state).toBe("preview_ready");
  });

  it("a start over the hard cap is refused 429 rate_limited", async () => {
    const s = await setup({ maxQueued: 1 });
    const a = s.item("first");
    const b = s.item("second");
    let release!: () => void;
    s.fake.state.hold = new Promise<void>((r) => (release = r));
    expect((await s.call(s.cast.operator, "POST", a, "/preview", {})).status).toBe(202);
    const res = await s.call(s.cast.operator, "POST", b, "/preview", {});
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: { code: "rate_limited" } });
    release();
    await s.ready(a);
  });

  it("confirm re-checks the assignee: busy by then is 409 assignee_busy and the preview stays confirmable", async () => {
    const s = await setup();
    const m = await s.machine(false);
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    m.setBusy(true);
    const res = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "assignee_busy" } });
    m.setBusy(false);
    expect((await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token })).status).toBe(200);
  });

  it("a graduation clears the item's observation pool", async () => {
    const s = await setup();
    const id = s.item();
    await fetch(`${s.hub.url}/v1/work/${id}/observations?wolf=alpha`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...s.cast.wolves.alpha! },
      body: JSON.stringify({ observations: [{ id: "o1", content: "seen one", work: id }] }),
    });
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(await (await s.call(s.cast.operator, "GET", id, "/observations")).json()).toEqual({ total: 0, byWork: [] });
  });

  it("a wrong token and an expired preview are refused 409 preview_stale", async () => {
    const s = await setup({ ttlMs: 120 });
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const wrong = await s.call(s.cast.operator, "POST", id, "/confirm", { token: "nope" });
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toMatchObject({ error: { code: "preview_stale" } });
    await sleep(200);
    const expired = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(await expired.json()).toMatchObject({ error: { code: "preview_stale" } });
    expect(await s.status(id)).toEqual({ state: "none" });
  });

  it("the observations route counts what the hub store holds for the item", async () => {
    const s = await setup();
    const id = s.item();
    await fetch(`${s.hub.url}/v1/work/${id}/observations?wolf=alpha`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...s.cast.wolves.alpha! },
      body: JSON.stringify({
        observations: [
          { id: "o1", content: "seen one", work: id },
          { id: "o2", content: "seen two", work: id },
        ],
      }),
    });
    const res = await s.call(s.cast.operator, "GET", id, "/observations");
    expect(await res.json()).toEqual({ total: 2, byWork: [{ id, title: "ship it", count: 2 }] });
  });

  it("a graduation emits work.graduation-requested with the job id as previewId, and a direct one emits work.graduated", async () => {
    const s = await setup();
    const id = s.item();
    const ac = new AbortController();
    const stream = await fetch(`${s.hub.url}/v1/events`, { headers: s.cast.operator, signal: ac.signal });
    const reader = stream.body!.getReader();
    let buf = "";
    const pump = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const r = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (r.done) return;
        buf += dec.decode(r.value, { stream: true });
      }
    })();
    const typed = () =>
      [...buf.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!)).filter((e) => e?.actor && /^work\./.test(e.type)) as {
        type: string;
        data: Record<string, unknown>;
      }[];
    await s.call(s.cast.wolves.alpha!, "POST", id, "/preview", {});
    const done = await s.ready(id);
    await s.call(s.cast.wolves.alpha!, "POST", id, "/confirm", { token: done.preview.token });
    const requested = await eventually(() => typed().find((e) => e.type === "work.graduation-requested"), "graduation-requested");
    expect(requested.data).toMatchObject({ itemId: id, previewId: done.jobId });
    const id2 = s.item("direct");
    await s.call(s.cast.operator, "POST", id2, "/preview", {});
    const d2 = await s.ready(id2);
    await s.call(s.cast.operator, "POST", id2, "/confirm", { token: d2.preview.token });
    const graduated = await eventually(() => typed().find((e) => e.type === "work.graduated" && e.data.itemId === id2), "graduated");
    expect(graduated.data).toMatchObject({ itemId: id2, contributionIds: [id2] });
    ac.abort();
    await pump;
    expect(existsSync(s.dir)).toBe(true);
  });
});

describe("graduation preview events (work-wolfpack-7RBM8p3)", () => {
  async function watch(s: Awaited<ReturnType<typeof setup>>) {
    const ac = new AbortController();
    const stream = await fetch(`${s.hub.url}/v1/events`, { headers: s.cast.operator, signal: ac.signal });
    const reader = stream.body!.getReader();
    let buf = "";
    const pump = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const r = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (r.done) return;
        buf += dec.decode(r.value, { stream: true });
      }
    })();
    const updates = () =>
      [...buf.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!)).filter((e) => e?.actor && e.type === "work.graduation-updated") as {
        workspace?: string;
        data: Record<string, unknown>;
      }[];
    return {
      updates,
      stop: async () => {
        ac.abort();
        await pump;
      },
    };
  }

  it("emits work.graduation-updated {itemId, status: preview_ready} when the preview job finishes", async () => {
    const s = await setup();
    const id = s.item();
    const w = await watch(s);
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    await s.ready(id);
    const ev = await eventually(() => w.updates().find((e) => e.data.itemId === id), "graduation-updated");
    expect(ev.data).toEqual({ itemId: id, status: "preview_ready" });
    expect(ev.workspace).toBe(FIXTURE_DOMAIN);
    await w.stop();
  });

  it("emits work.graduation-updated with status error when the preview job fails", async () => {
    const s = await setup({ cost: 0.5 });
    await fetch(`${s.hub.url}/v1/kb/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...s.cast.operator },
      body: JSON.stringify({ graduation: { maxCostUsd: 0.25 } }),
    });
    const id = s.item();
    const w = await watch(s);
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const ev = await eventually(() => w.updates().find((e) => e.data.itemId === id), "graduation-updated");
    expect(ev.data).toEqual({ itemId: id, status: "error" });
    await w.stop();
  });
});

describe("graduation tidy preview", () => {
  const LONG_A = "Added the cache layer to the read path with a long explanation of why";
  const LONG_B = "Added the cache layer to the read path, with a long explanation of why again";
  const at = "2026-12-03T09:00:00.000Z";
  const line = (text: string, ids: string[]) => ({ at, src: "alpha", kind: "change", text, ids });
  type S = Awaited<ReturnType<typeof setup>>;
  const withRecord = (s: S, id: string) => applyOps(s.roots, id, [{ op: "recordAppend", lines: [line(LONG_A, ["o1"]), line(LONG_B, ["o2"])] }]);
  const merged = { lines: [{ group: "Changes", text: "Added the cache layer to the read path", from: ["l1", "l2"] }] };
  const recordOf = async (s: S, id: string) =>
    ((await (await fetch(`${s.hub.url}/v1/work/${id}/record`, { headers: s.cast.operator })).json()) as { record: string }).record;

  it("tidies before it distills, shows the Record before and after with the cost, and writes nothing until the owner confirms", async () => {
    const s = await setup();
    const id = s.item();
    withRecord(s, id);
    const original = await recordOf(s, id);
    s.fake.state.tidyReply = merged;
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    expect(s.fake.state.steps[0]).toBe("workTidy");
    expect(s.fake.state.steps.length).toBe(2);
    expect(s.fake.state.prompts[1]).toContain("Added the cache layer to the read path");
    expect(s.fake.state.prompts[1]).not.toContain("<!-- src");
    expect(done.preview.record).toMatchObject({ status: "tidied" });
    expect(done.preview.record.before).toContain(LONG_B);
    expect(done.preview.record.after).not.toContain(LONG_B);
    expect(done.preview.record.after).not.toContain("<!-- src");
    expect(done.preview.cost).toMatchObject({ totalUsd: 0.02, capUsd: expect.any(Number), tokens: { tidy: 120, total: 370 } });
    expect(await recordOf(s, id)).toBe(original);
    await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    const after = await recordOf(s, id);
    expect(after).not.toContain(LONG_B);
    const stored = (await (await fetch(`${s.hub.url}/v1/work/${id}`, { headers: s.cast.operator })).json()) as { body: string };
    expect(stored.body).toContain("<!-- src:o1,o2,final-pass:");
  });

  it("keeps lines appended after the preview: the confirm still graduates but the tidied Record is not applied", async () => {
    const s = await setup();
    const id = s.item();
    withRecord(s, id);
    s.fake.state.tidyReply = merged;
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    applyOps(s.roots, id, [{ op: "recordAppend", lines: [line("A late finding nobody had seen", ["o9"])] }]);
    const res = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(await res.json()).toMatchObject({ state: "graduated" });
    const after = await recordOf(s, id);
    expect(after).toContain("A late finding nobody had seen");
    expect(after).toContain(LONG_B);
  });

  it("keeps the original Record when the answer loses an observation id", async () => {
    const s = await setup();
    const id = s.item();
    withRecord(s, id);
    s.fake.state.tidyReply = { lines: [{ group: "Changes", text: "Added the cache layer", from: ["l1"] }] };
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    expect(done.preview.record).toMatchObject({ status: "unchanged", reason: "lost-id" });
    await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(await recordOf(s, id)).toContain(LONG_B);
  });

  it("a confirm refused because the assignee is busy keeps the tidy for the retry", async () => {
    const s = await setup();
    const m = await s.machine(false);
    const id = s.item();
    withRecord(s, id);
    s.fake.state.tidyReply = merged;
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    m.setBusy(true);
    expect((await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token })).status).toBe(409);
    m.setBusy(false);
    expect((await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token })).status).toBe(200);
    expect(await recordOf(s, id)).not.toContain(LONG_B);
  });

  it("the assignee wolf's filed request carries the tidy and the owner's approval applies it", async () => {
    const s = await setup();
    const id = s.item();
    withRecord(s, id);
    s.fake.state.tidyReply = merged;
    await s.call(s.cast.wolves.alpha!, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const filed = (await (await s.call(s.cast.wolves.alpha!, "POST", id, "/confirm", { token: done.preview.token })).json()) as {
      result: { requestId: string };
    };
    expect(await recordOf(s, id)).toContain(LONG_B); // filing writes nothing
    const approve = await fetch(`${s.hub.url}/v1/work/requests/${filed.result.requestId}/approve`, { method: "POST", headers: s.cast.operator });
    expect(approve.status).toBe(200);
    expect(await recordOf(s, id)).not.toContain(LONG_B);
  });

  it("a wolf cannot file its own request with a tidy: the owner's approval leaves the Record alone", async () => {
    const s = await setup();
    const id = s.item();
    withRecord(s, id);
    const hash = workRecordHash(s.roots, id)!;
    const contribution = { id: "t1", title: "T", summary: "s", body: "b", initiative: false, history: [] };
    const filed = await fetch(`${s.hub.url}/v1/work/${id}/requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...s.cast.wolves.alpha! },
      body: JSON.stringify({
        wolf: "alpha",
        kind: "graduate",
        preview: { contributions: [contribution], tidy: { recordHash: hash, record: "## Record\n\nrewritten by the wolf" } },
      }),
    });
    const rid = ((await filed.json()) as { request: { id: string } }).request.id;
    await fetch(`${s.hub.url}/v1/work/requests/${rid}/approve`, { method: "POST", headers: s.cast.operator });
    expect(await recordOf(s, id)).toContain(LONG_B);
    expect(await recordOf(s, id)).not.toContain("rewritten by the wolf");
  });
});

describe("deferred promote after an approval while the machine was away (F9d)", () => {
  const promoteCmds = (m: { cmds(): { kind: string }[] }) => m.cmds().filter((c) => c.kind === "graduation.promote");
  async function graduate(s: Awaited<ReturnType<typeof setup>>) {
    const id = s.item();
    await s.call(s.cast.operator, "POST", id, "/preview", {});
    const done = await s.ready(id);
    const res = await s.call(s.cast.operator, "POST", id, "/confirm", { token: done.preview.token });
    expect(res.status).toBe(200); // the approval never waits for the machine
    return id;
  }

  it("approved while offline: the promote reaches the machine once when it comes back, and a later reconnect does not repeat it", async () => {
    const s = await setup();
    const id = await graduate(s);
    const first = await s.machine(false);
    const got = await eventually(() => promoteCmds(first)[0], "promote delivered on reconnect");
    expect(got).toMatchObject({ kind: "graduation.promote", args: { workId: id, wolf: "alpha" } });
    await sleep(100);
    await first.drop();
    const second = await s.machine(false);
    await sleep(300);
    expect(promoteCmds(second)).toEqual([]);
    expect(promoteCmds(first)).toHaveLength(1);
  });

  it("a machine that never answered gets it again on the next reconnect, and a failed promote is an ack that is not retried", async () => {
    const s = await setup();
    await graduate(s);
    const silent = await s.machine(false, "silent");
    await eventually(() => promoteCmds(silent)[0], "first delivery");
    await silent.drop();
    const failing = await s.machine(false, "failed");
    await eventually(() => promoteCmds(failing)[0], "redelivered after the unacked one");
    await sleep(100);
    await failing.drop();
    const third = await s.machine(false);
    await sleep(300);
    expect(promoteCmds(third)).toEqual([]); // 'failed' cleared the marker; the graduation stands
  });

  it("approved while the machine is online: delivered at once, once", async () => {
    const s = await setup();
    const m = await s.machine(false);
    await graduate(s);
    await eventually(() => promoteCmds(m)[0], "delivered at approval");
    await sleep(300);
    expect(promoteCmds(m)).toHaveLength(1);
  });
});
