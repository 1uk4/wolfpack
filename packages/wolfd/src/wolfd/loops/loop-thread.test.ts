/** Loop threads (work-wolfpack-uQZeXFE): POST /v1/wolves/:name/loops/run starts one run in its own plain thread; the first turn's end reports to the hub. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ScriptStep } from "@wolfpack/protocol/testing";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";
import { saveHeld } from "../threads/queue/held-store.js";
import { loopNeedsYou, loopSummary } from "./loop-thread.js";

const ID = "work-wolfpack-loop0001";
const BODY = "# Loop\n\n## Prompt\n\nCheck the build and tidy the notes.\n\n## Plan\n\nignored\n";

let workApi: Server | undefined;
let den: string | undefined;
let server: WolfServer | undefined;
let results: Array<{ path: string; body: { status: string; summary: string } }> = [];
/** The engine's store: it outlives a wolfd restart within one test. */
const engines = new Map<string, ScriptedEngine>();
/** Conversations the wolf opened again (not created). */
let opened: string[] = [];
afterEach(async () => {
  await server?.close();
  await new Promise<void>((r) => (workApi ? workApi.close(() => r()) : r()));
  if (den) rmSync(den, { recursive: true, force: true });
  workApi = den = server = undefined;
  results = [];
  engines.clear();
  opened = [];
});

async function boot(o: { script?: ScriptStep[]; delayMs?: number; minutes?: number; keepDen?: boolean } = {}): Promise<string> {
  workApi = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST") {
        results.push({ path: req.url ?? "", body: JSON.parse(raw) });
        return void res.writeHead(200).end(JSON.stringify({ ok: true }));
      }
      const item = {
        id: ID,
        kind: "task",
        title: "Nightly tidy",
        stage: "in_build",
        domain: "wolfpack",
        dependsOn: [],
        durationMinutes: o.minutes ?? 60,
        loop: {
          repeat: "0 2 * * *",
          whenBusy: "parallel",
          ifOffline: "skip",
          enabled: true,
          lastRun: { at: "2026-12-23T02:00:00Z", status: "ok", summary: "tidied 3 notes" },
        },
      };
      res.writeHead(200).end(JSON.stringify({ item, body: BODY }));
    });
  });
  await new Promise<void>((r) => workApi!.listen(0, "127.0.0.1", r));
  const endpoint = `http://127.0.0.1:${(workApi.address() as AddressInfo).port}`;
  den ??= mkdtempSync(join(tmpdir(), "wolfd-loop-"));
  const conversations = {
    create: async () => {
      const e = new ScriptedEngine({ delayMs: o.delayMs ?? 1, id: `${101 + engines.size}`, ...(o.script ? { script: o.script } : {}) });
      engines.set(e.id, e);
      return e;
    },
    get: async (id: string) => {
      opened.push(id);
      return engines.get(id);
    },
  };
  server = new WolfServer({
    name: "w",
    den,
    conversation: new ScriptedEngine({ delayMs: o.delayMs ?? 1, id: "900" }),
    conversations,
    work: { endpoint, token: "tok" },
  });
  await server.attach();
  return await server.listen();
}
const run = (url: string, runId: string, whenBusy: "parallel" | "wait" = "parallel") =>
  fetch(`${url}/v1/wolves/w/loops/run`, { method: "POST", body: JSON.stringify({ workId: ID, runId, whenBusy }) }).then((r) => r.json());
const detail = (url: string, id: string) => fetch(`${url}/v1/threads/${encodeURIComponent(id)}`).then((r) => r.json());
const until = async (f: () => boolean) => {
  for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};
const text = (t: string): ScriptStep[] => [{ kind: "text", text: t }];
async function restart(): Promise<string> {
  await server!.close();
  await new Promise<void>((r) => workApi!.close(() => r()));
  server = undefined;
  results = [];
  return boot();
}
/** What was said (the scripted engine stamps a new time on every read). */
const said = (t: { messages: Array<{ id: string; role: string; text: string }> }) => t.messages.map(({ id, role, text }) => ({ id, role, text }));
const submit = (url: string, id: string) =>
  fetch(`${url}/v1/threads/${encodeURIComponent(id)}/submit`, { method: "POST", body: JSON.stringify({ input: "again", whenBusy: "steer" }) });
/** One finished run, then a restart. */
async function finishedRunThenRestart(before?: (threadId: string) => void) {
  const url = await boot({ script: text("All done.\nSUMMARY: fine") });
  const { threadId } = await run(url, "r1");
  await until(() => results.length === 1);
  const saw = await detail(url, threadId);
  before?.(threadId);
  return { url: await restart(), threadId: threadId as string, saw };
}

describe("loop run threads", () => {
  it("starts a plain thread bound to the item with the prompt and last run, leaves home alone, and reports the SUMMARY line", async () => {
    const url = await boot({ script: text("All done.\nSUMMARY: built fine, tidied 2 notes") });
    const homeBefore = await detail(url, "w/home");
    const r = await run(url, "r1");
    expect(r).toEqual({ status: "started", threadId: "w/loop-work-wolfpack-loop0001-r1" });
    const t = await detail(url, r.threadId);
    expect(t).toMatchObject({ kind: "loop", boundWorkItem: ID });
    expect(t.workspace?.isWorktree).not.toBe(true);
    const first = t.messages.find((m: { role: string }) => m.role === "user").text as string;
    expect(first).toContain("Check the build and tidy the notes.");
    expect(first).not.toContain("ignored");
    expect(first).toContain("tidied 3 notes");
    expect(first).toContain("SUMMARY:");
    await until(() => results.length === 1);
    expect(results[0]).toEqual({ path: `/v1/work/${ID}/loop/runs/r1/result`, body: { status: "ok", summary: "built fine, tidied 2 notes" } });
    expect((await detail(url, "w/home")).messages).toEqual(homeBefore.messages);
    expect(await detail(url, r.threadId)).toMatchObject({ closed: true }); // the run is over; the record stays
  });

  it("answers busy and creates no thread when whenBusy is wait and the home thread has a turn running; parallel still starts", async () => {
    const url = await boot({ delayMs: 150 });
    await fetch(`${url}/v1/threads/w%2Fhome/submit`, { method: "POST", body: JSON.stringify({ input: "work", whenBusy: "reject" }) });
    let busy = false;
    for (let i = 0; i < 100 && !busy; i++) {
      busy = (await detail(url, "w/home")).busy === true;
      if (!busy) await new Promise((r) => setTimeout(r, 10));
    }
    expect(busy).toBe(true);
    expect(await run(url, "r1", "wait")).toEqual({ status: "busy" });
    const all = await fetch(`${url}/v1/threads`).then((r) => r.json());
    expect(all.items.some((t: { kind: string }) => t.kind === "loop")).toBe(false);
    expect(await run(url, "r2", "parallel")).toMatchObject({ status: "started" });
  });

  it("refuses a second run of the same loop while one is in flight", async () => {
    const url = await boot({ delayMs: 150 });
    expect(await run(url, "r1")).toMatchObject({ status: "started" });
    expect(await run(url, "r2")).toEqual({ status: "already_running" });
  });

  it("stops the turn at durationMinutes and reports failed 'time cap reached'", async () => {
    const url = await boot({ delayMs: 400, minutes: 0.001 });
    expect(await run(url, "r1")).toMatchObject({ status: "started" });
    await until(() => results.length === 1);
    expect(results[0].body).toEqual({ status: "failed", summary: "time cap reached" });
  });

  it("closes a run left unfinished by a restart and reports failed 'wolfd restarted'", async () => {
    const url = await boot({ delayMs: 400 });
    await run(url, "r1");
    await server!.close(); // killed mid-turn: the saved thread has no closing reason
    await new Promise<void>((res) => workApi!.close(() => res()));
    results = [];
    server = undefined;
    await boot();
    await until(() => results.some((x) => x.body.summary === "wolfd restarted"));
    expect(results.find((x) => x.body.summary === "wolfd restarted")).toEqual({
      path: `/v1/work/${ID}/loop/runs/r1/result`,
      body: { status: "failed", summary: "wolfd restarted" },
    });
  });
});

describe("a finished run's thread after a restart", () => {
  it("opens read-only with its conversation, is loaded only when asked for, and refuses a message without running anything", async () => {
    const { url, threadId, saw } = await finishedRunThenRestart();
    expect(opened).toEqual([]);
    const [a, b] = await Promise.all([detail(url, threadId), detail(url, threadId)]);
    expect(a).toMatchObject({ kind: "loop", boundWorkItem: ID, closed: true, closedReason: "loop run finished", busy: false });
    expect(said(a)).toEqual(said(saw));
    expect(said(b)).toEqual(said(saw));
    const stream = await fetch(`${url}/v1/threads/${encodeURIComponent(threadId)}/stream`);
    expect(stream.status).toBe(200);
    await stream.body?.cancel();
    const res = await submit(url, threadId);
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("thread_closed");
    expect(said(await detail(url, threadId))).toEqual(said(saw));
    expect(results).toEqual([]);
  });

  it("does not deliver a message still waiting on disk when it is opened", async () => {
    const { url, threadId, saw } = await finishedRunThenRestart((id) =>
      saveHeld(den!, id, [{ id: "h1", text: "a waiting report", whenBusy: "followUp", refs: [], origin: "agent" }]),
    );
    await detail(url, threadId);
    await new Promise((r) => setTimeout(r, 100));
    const t = await detail(url, threadId);
    expect(t.busy).toBe(false);
    expect(said(t)).toEqual(said(saw));
  });

  it("answers 404 for a run thread that was never saved", async () => {
    const url = await boot();
    expect((await fetch(`${url}/v1/threads/${encodeURIComponent(`w/loop-${ID}-nope`)}`)).status).toBe(404);
  });
});

describe("loop.run body", () => {
  it("rejects a runId outside [A-Za-z0-9_-]{1,100}", async () => {
    const url = await boot();
    const r = await fetch(`${url}/v1/wolves/w/loops/run`, { method: "POST", body: JSON.stringify({ workId: ID, runId: "a/../b", whenBusy: "parallel" }) });
    expect(r.status).toBe(400);
  });
});

describe("loopSummary", () => {
  it("takes the last SUMMARY: line, else the first line of the reply, at most 140 characters", () => {
    expect(loopSummary("Did stuff\nSUMMARY: one\nmore\nSUMMARY: two")).toBe("two");
    expect(loopSummary("\n\n## Result\nfirst line\nsecond")).toBe("Result");
    expect(loopSummary(`SUMMARY: ${"x".repeat(200)}`)).toHaveLength(140);
  });
});

describe("loopNeedsYou", () => {
  it("takes the last NEEDS-YOU: line at most 140 characters, and nothing when absent", () => {
    expect(loopNeedsYou("x\nNEEDS-YOU: first\nSUMMARY: s\n**NEEDS-YOU: approve the PR**")).toBe("approve the PR");
    expect(loopNeedsYou("all fine\nSUMMARY: s")).toBeUndefined();
    expect(loopNeedsYou(`NEEDS-YOU: ${"y".repeat(200)}`)).toHaveLength(140);
  });
});
