/** A finished loop run's thread is history: nothing on it may start a turn. A running one still works as before. Real engine, scripted model. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionRuntime } from "../run.js";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { Type } from "@wolfpack/engine/extension";
import { plainCall, plainCardExtension } from "../testing/test-ask-call.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

const ID = "work-wolfpack-loop0001";
let tw: TestWolf | undefined;
let workApi: Server | undefined;
let root: string | undefined;
let results: Array<{ status: string; needsYou?: string }> = [];
afterEach(async () => {
  await tw?.stop();
  await new Promise<void>((r) => (workApi ? workApi.close(() => r()) : r()));
  if (root) rmSync(root, { recursive: true, force: true });
  tw = workApi = root = undefined;
  results = [];
});

/** A tool that keeps the turn running until released: a card raised beside it is answered mid-run. */
let release = () => {};
const holdExtension = (rt: ExtensionRuntime) =>
  adaptToDurable(
    {
      name: "hold",
      tools: [
        {
          name: "hold",
          description: "wait",
          parameters: Type.Object({}),
          async execute() {
            await new Promise<void>((r) => (release = r));
            return { content: [{ type: "text" as const, text: "ok" }] };
          },
        },
      ],
    },
    { wolfDen: rt.den, wolfName: "testwolf", onCardTool: rt.onCardTool },
  );

async function boot(script: FauxResponseStep[]): Promise<TestWolf> {
  workApi ??= await new Promise<Server>((resolve) => {
    const s = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => (raw += d));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url?.endsWith("/result")) results.push(JSON.parse(raw));
        const item = { id: ID, kind: "task", title: "Nightly", stage: "in_build", domain: "wolfpack", dependsOn: [] };
        res.end(JSON.stringify(req.method === "GET" ? { item, body: "## Prompt\n\nCheck.\n" } : { ok: true }));
      });
    });
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
  tw = await startTestWolf({
    script,
    hooks: { extensions: (rt) => [plainCardExtension(rt), holdExtension(rt)] },
    env: { WORK_ENDPOINT: `http://127.0.0.1:${(workApi.address() as AddressInfo).port}`, WORK_TOKEN: "tok" },
    root: (root ??= mkdtempSync(join(tmpdir(), "loop-closed-"))), // kept across a restart
  });
  return tw;
}

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${tw!.url}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() };
};
const at = (id: string) => `/v1/threads/${encodeURIComponent(id)}`;
const cards = async () => (await call("GET", "/v1/wolves/testwolf/cards")).body.cards as Array<{ callId: string; threadId: string }>;
const run = async () => (await call("POST", "/v1/wolves/testwolf/loops/run", { workId: ID, runId: "r1", whenBusy: "parallel" })).body.threadId as string;
const ask = (...q: string[]) =>
  fauxAssistantMessage(
    q.map((question) => plainCall({ question })),
    { stopReason: "toolUse" },
  );

/** The finished thread: no card waits, it is not needs-you, the question is still in the transcript, and skip and compact are refused. */
async function expectHistory(id: string, callId: string): Promise<void> {
  const t = (await call("GET", at(id))).body;
  expect(t).toMatchObject({ closed: true, status: "idle", busy: false });
  expect(t.pendingCards).toBeUndefined();
  expect(JSON.stringify(t.messages)).toContain("Which branch?");
  expect(await cards()).toEqual([]);
  const requests = tw!.scripted.faux.state.callCount;
  for (const path of [`${at(id)}/cards/${callId}/skip`, `${at(id)}/compact`]) {
    const res = await call("POST", path);
    expect([res.status, res.body.error?.code]).toEqual([409, "thread_closed"]);
  }
  expect(tw!.scripted.faux.state.callCount).toBe(requests);
}

describe("a finished loop run that left a question card", () => {
  it("tells the owner the question, drops the card, and refuses skip and compact, before and after a restart", async () => {
    await boot([ask("Which branch?"), fauxAssistantMessage("unused")]);
    const id = await run();
    await vi.waitFor(() => expect(results).toMatchObject([{ status: "ok", needsYou: "Which branch?" }]));
    const callId = JSON.stringify((await call("GET", at(id))).body.messages).match(/"callId":"([^"]+)"/)![1];
    await expectHistory(id, callId);
    await tw!.stop();
    await boot([]);
    await expectHistory(id, callId);
  });
});

describe("a running loop run", () => {
  it("raises cards and takes an answer and a skip", async () => {
    const asking = fauxAssistantMessage([plainCall({ question: "Which branch?" }), plainCall({ question: "Which tag?" }), fauxToolCall("hold", {})], {
      stopReason: "toolUse",
    });
    await boot([asking, fauxAssistantMessage("SUMMARY: done"), fauxAssistantMessage("SUMMARY: done")]);
    const id = await run();
    await vi.waitFor(async () => expect(await cards()).toHaveLength(2));
    const [first, second] = await cards();
    expect(await call("POST", `${at(id)}/cards/${first.callId}/answer`, { answers: { answer: { value: "main" } } })).toMatchObject({ status: 200 });
    expect(await call("POST", `${at(id)}/cards/${second.callId}/skip`)).toMatchObject({ status: 200 });
    release();
    await vi.waitFor(() => expect(results).toMatchObject([{ status: "ok", summary: "done" }]));
  });
});
