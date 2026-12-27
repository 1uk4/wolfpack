/** A finished loop run's thread is history: nothing on it may start a turn. A running one still works as before. Real engine, scripted model. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const FEATURE = "work-wolfpack-feat0001";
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
        const feature = req.url?.includes(FEATURE);
        const item = { id: feature ? FEATURE : ID, kind: feature ? "feature" : "task", title: "Nightly", stage: "in_build", domain: "wolfpack", dependsOn: [] };
        res.end(JSON.stringify(req.method === "GET" ? { item, body: "## Prompt\n\nCheck.\n" } : { ok: true }));
      });
    });
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
  tw = await startTestWolf({
    script,
    hooks: { extensions: (rt) => [plainCardExtension(rt), holdExtension(rt)] },
    env: {
      WOLFPACK_SUBAGENT_SLOT_POLL_MS: "50",
      WOLFPACK_SUBAGENT_SLOTS: join((root ??= mkdtempSync(join(tmpdir(), "loop-closed-"))), "slots"),
      WORK_ENDPOINT: `http://127.0.0.1:${(workApi.address() as AddressInfo).port}`,
      WORK_TOKEN: "tok",
    },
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

/** The finished thread: no card waits, it is not needs-you, the question is still in the transcript, and compact is refused; a skip succeeds; none of it reaches the model. */
async function expectHistory(id: string, callId: string): Promise<void> {
  const t = (await call("GET", at(id))).body;
  expect(t).toMatchObject({ closed: true, status: "idle", busy: false });
  expect(t.pendingCards).toBeUndefined();
  expect(JSON.stringify(t.messages)).toContain("Which branch?");
  expect(await cards()).toEqual([]);
  const requests = tw!.scripted.faux.state.callCount;
  expect((await call("POST", `${at(id)}/cards/${callId}/skip`)).status).toBe(200);
  const res = await call("POST", `${at(id)}/compact`);
  expect([res.status, res.body.error?.code]).toEqual([409, "thread_closed"]);
  expect(tw!.scripted.faux.state.callCount).toBe(requests);
}

describe("a finished loop run that left a question card", () => {
  it("tells the owner the question, drops the card, and lets skip change nothing and refuses compact, before and after a restart", async () => {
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

describe("a run that ends with one of two sibling cards answered", () => {
  it("asks the owner only the question still open", async () => {
    const asking = fauxAssistantMessage([plainCall({ question: "Which branch?" }), plainCall({ question: "Which tag?" }), fauxToolCall("hold", {})], {
      stopReason: "toolUse",
    });
    await boot([asking, fauxAssistantMessage("waiting")]);
    const id = await run();
    await vi.waitFor(async () => expect(await cards()).toHaveLength(2));
    const [first] = await cards();
    await call("POST", `${at(id)}/cards/${first.callId}/answer`, { answers: { answer: { value: "main" } } });
    release();
    await vi.waitFor(() => expect(results).toMatchObject([{ status: "ok", needsYou: "Which tag?" }]));
  });
});

describe("a card left in a closed feature thread", () => {
  it("is cleared by a skip without a model request, stays cleared after a restart, and still refuses an answer", async () => {
    await boot([ask("Which branch?"), fauxAssistantMessage("unused")]);
    const id = (await call("POST", "/v1/threads", { kind: "feature", workItemId: FEATURE, firstPrompt: "go" })).body.id as string;
    await vi.waitFor(async () => expect(await cards()).toHaveLength(1));
    const [{ callId }] = await cards();
    await vi.waitFor(async () => expect((await call("GET", at(id))).body.busy).toBe(false));
    expect((await call("PATCH", at(id), { closed: true })).status).toBe(200);
    const requests = tw!.scripted.faux.state.callCount;
    const answer = await call("POST", `${at(id)}/cards/${callId}/answer`, { answers: { answer: { value: "main" } } });
    expect([answer.status, answer.body.error?.code]).toEqual([409, "thread_closed"]);
    expect((await call("POST", `${at(id)}/cards/${callId}/skip`)).status).toBe(200);
    expect(await cards()).toEqual([]);
    expect((await call("GET", at(id))).body).toMatchObject({ status: "idle" });
    expect(tw!.scripted.faux.state.callCount).toBe(requests);
    await tw!.stop();
    await boot([]);
    expect((await call("GET", at(id))).body).toMatchObject({ closed: true, status: "idle" });
    expect(await cards()).toEqual([]);
    expect(tw!.scripted.faux.state.callCount).toBe(0);
  });
});

describe("a sub-agent of a finished loop run", () => {
  it("has no card left once the run ends or after a restart, and answering the old one does not resume it", async () => {
    const reply: FauxResponseStep = (context) => {
      const seen = JSON.stringify(context.messages);
      const toolDone = seen.includes('"toolResult"');
      if (seen.includes("Check.")) return toolDone ? fauxAssistantMessage("SUMMARY: done") : spawn;
      return toolDone ? fauxAssistantMessage("unused") : ask("Which tag?");
    };
    const spawn = fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look", name: "kid" }), { stopReason: "toolUse" });
    await boot(Array.from({ length: 6 }, () => reply));
    mkdirSync(join(root!, "agent", "agents"), { recursive: true });
    writeFileSync(
      join(root!, "agent", "agents", "tester.md"),
      "---\nname: tester\ndescription: A test agent\nmodel: fast\ntools: read, plain_card\n---\n\nYou are a test agent.\n",
    );
    const id = await run();
    await vi.waitFor(() => expect(results).toHaveLength(1));
    let threadId = "";
    let callId = "";
    await vi.waitFor(async () => {
      threadId = (await call("GET", `${at(id)}/children`)).body.items[0].id;
      const child = (await call("GET", at(threadId))).body;
      expect(child.busy).toBe(false);
      callId = JSON.stringify(child.messages).match(/"callId":"([^"]+)"/)![1];
    });
    const refused = async () => {
      expect(await cards()).toEqual([]);
      const requests = tw!.scripted.faux.state.callCount;
      const answer = await call("POST", `${at(threadId)}/cards/${callId}/answer`, { answers: { answer: { value: "v1" } } });
      expect([answer.status, answer.body.error?.code]).toEqual([409, "thread_closed"]);
      expect(tw!.scripted.faux.state.callCount).toBe(requests);
    };
    await refused();
    await tw!.stop();
    await boot([]);
    await refused();
  });
});
