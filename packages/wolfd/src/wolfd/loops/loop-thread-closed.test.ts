/** A finished loop run's thread is history: nothing on it may start a turn. A running one still works as before. Real engine, scripted model. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionRuntime } from "../run.js";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { Type } from "@wolfpack/engine/extension";
import { plainCall, plainCardExtension } from "../testing/test-ask-call.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";
import { ThreadRuntime } from "../threads/thread.js";

const ID = "work-wolfpack-loop0001";
const FEATURE = "work-wolfpack-feat0001";
let tw: TestWolf | undefined;
let workApi: Server | undefined;
let root: string | undefined;
let results: Array<{ status: string; summary?: string; needsYou?: string }> = [];
afterEach(async () => {
  await tw?.stop();
  await new Promise<void>((r) => (workApi ? workApi.close(() => r()) : r()));
  if (root) rmSync(root, { recursive: true, force: true });
  tw = workApi = root = undefined;
  results = [];
  holding = 0;
});

let holding = 0;
const held = (n = 1) => vi.waitFor(() => expect(holding).toBe(n));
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
            await new Promise<void>((r) => {
              release = r;
              holding++;
            });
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
const startRun = async (runId: string, whenBusy: "parallel" | "wait" = "parallel") =>
  (await call("POST", "/v1/wolves/testwolf/loops/run", { workId: ID, runId, whenBusy })).body as { status: string; threadId: string };
const run = async () => (await startRun("r1")).threadId;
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

let seen: string[] = [];
const says =
  (text: string): FauxResponseStep =>
  (context) => {
    seen.push(JSON.stringify(context.messages));
    return fauxAssistantMessage(text);
  };
const calls = (...content: Parameters<typeof fauxAssistantMessage>[0] & object[]): FauxResponseStep => fauxAssistantMessage(content, { stopReason: "toolUse" });

const reply = (id: string, input: string, extra: object = {}) => call("POST", `${at(id)}/submit`, { input, whenBusy: "steer", ...extra });
const detail = async (id: string) => (await call("GET", at(id))).body;
const idle = async (id: string, text: string) =>
  vi.waitFor(async () => {
    const t = await detail(id);
    expect(JSON.stringify(t.messages)).toContain(text);
    expect(t.busy).toBe(false);
  });
const den = (): string => {
  const found = readdirSync(root!, { recursive: true, encoding: "utf8" }).find((f) => f.endsWith(join("wolfd", "threads.json")))!;
  return join(root!, found, "..", "..");
};
const restart = async (script: FauxResponseStep[], between = () => {}) => {
  await tw!.stop();
  between();
  await boot(script);
};
const finished = async () => {
  const id = await run();
  await vi.waitFor(() => expect(results).toHaveLength(1));
  await idle(id, "SUMMARY: done");
  return id;
};

describe("an owner reply to a finished loop run", () => {
  it("continues the conversation, also after a restart, with the run's result untouched", async () => {
    seen = [];
    await boot([says("SUMMARY: done"), says("first answer")]);
    const id = await finished();
    expect((await detail(id)).settings.autonomy).toBe("hands-off");
    expect((await reply(id, "why that?")).status).toBe(200);
    await idle(id, "first answer");
    expect(seen.at(-1)).toContain("SUMMARY: done");
    expect(await detail(id)).toMatchObject({ closed: true, closedReason: "loop run finished", settings: { autonomy: "ask" } });
    expect((await call("PATCH", at(id), { autonomy: "auto-ship" })).status).toBe(200);
    await restart([says("second answer")]);
    expect((await reply(id, "and now?")).status).toBe(200);
    await idle(id, "second answer");
    expect(seen.at(-1)).toContain("why that?");
    expect(await detail(id)).toMatchObject({ closed: true, closedReason: "loop run finished", settings: { autonomy: "auto-ship" } });
    expect(results).toMatchObject([{ status: "ok", summary: "done" }]);
  });

  it("is streamed to an idle resume, which a finished run not replied to is not", async () => {
    await boot([says("SUMMARY: done"), says("first answer")]);
    const id = await finished();
    await reply(id, "why?");
    await idle(id, "first answer");
    const { lastEventId } = await detail(id);
    const abort = new AbortController();
    const res = await fetch(`${tw!.url}${at(id)}/stream?from=${lastEventId}`, { signal: abort.signal });
    const first = res.body!.getReader().read();
    const ended = await Promise.race([first.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 300))]);
    abort.abort();
    await first.catch(() => {});
    expect(ended).toBe(false);
  });

  it("does not block or join the next run", async () => {
    await boot([says("SUMMARY: done"), calls(fauxToolCall("hold", {})), says("SUMMARY: second"), says("chat over")]);
    const id = await finished();
    await reply(id, "wait here");
    await held();
    const next = await startRun("r2", "wait");
    expect(next.status).toBe("started");
    await vi.waitFor(() => expect(results).toHaveLength(2));
    expect((await detail(id)).busy).toBe(true);
    release();
    await idle(id, "chat over");
    expect(results).toMatchObject([{ summary: "done" }, { summary: "second" }]);
  });

  it("can raise a card that waits and is answered, also after a restart; the run's own card stays gone", async () => {
    seen = [];
    await boot([ask("Which branch?"), ask("Which tag?")]);
    const id = await run();
    await vi.waitFor(() => expect(results).toHaveLength(1));
    const old = JSON.stringify((await detail(id)).messages).match(/"callId":"([^"]+)"/)![1];
    await reply(id, "ask me");
    await vi.waitFor(async () => expect(await cards()).toHaveLength(1));
    const [{ callId }] = await cards();
    expect(callId).not.toBe(old);
    const oldCard = async () => {
      const requests = tw!.scripted.faux.state.callCount;
      const answer = await call("POST", `${at(id)}/cards/${old}/answer`, { answers: { answer: { value: "main" } } });
      expect(answer.status).toBe(404);
      await call("POST", `${at(id)}/cards/${old}/skip`);
      expect(tw!.scripted.faux.state.callCount).toBe(requests);
      expect(await cards()).toMatchObject([{ callId }]);
    };
    await oldCard();
    await restart([says("tag noted")]);
    expect(await cards()).toMatchObject([{ callId }]);
    expect(await detail(id)).toMatchObject({ status: "needs-you" });
    await oldCard();
    expect((await call("POST", `${at(id)}/cards/${callId}/answer`, { answers: { answer: { value: "v1" } } })).status).toBe(200);
    await idle(id, "tag noted");
    expect(seen.at(-1)).toContain("v1");
  });

  it("sends nothing the run had held or queued on disk", async () => {
    seen = [];
    await boot([says("SUMMARY: done")]);
    const id = await finished();
    await restart([says("first answer"), says("unused")], () => {
      const file = `${encodeURIComponent(id)}.json`;
      for (const dir of ["held", "queued"]) mkdirSync(join(den(), dir), { recursive: true });
      writeFileSync(join(den(), "held", file), JSON.stringify([{ id: "held-1", text: "HELD REPORT", whenBusy: "steer", refs: [], origin: "agent" }]));
      writeFileSync(join(den(), "queued", file), JSON.stringify([{ id: 9, text: "QUEUED NOTE", refs: [], origin: "owner", withdrawn: true }]));
    });
    await reply(id, "hello");
    await idle(id, "first answer");
    await restart([says("second answer")]);
    await reply(id, "again");
    await idle(id, "second answer");
    expect(seen.join()).not.toMatch(/HELD REPORT|QUEUED NOTE/);
    expect(tw!.scripted.faux.state.callCount).toBe(1);
  });

  it("does not send what the owner had queued into the run before it was stopped", async () => {
    seen = [];
    await boot([calls(fauxToolCall("hold", {})), says("stopped"), says("first answer"), says("unused")]);
    const id = await run();
    await held();
    expect((await reply(id, "MID RUN NOTE", { whenBusy: "followUp" })).body).toMatchObject({ disposition: "queued" });
    const stopped = call("POST", `${at(id)}/abort`);
    await new Promise((r) => setTimeout(r, 200));
    release();
    await stopped;
    await vi.waitFor(() => expect(results).toMatchObject([{ status: "failed" }]));
    await vi.waitFor(async () => expect(await detail(id)).toMatchObject({ closed: true, busy: false }));
    await reply(id, "hello");
    await idle(id, "first answer");
    expect(seen.join()).not.toContain("MID RUN NOTE");
  });

  const notSent = async (id: string) => {
    const abort = new AbortController();
    const res = await fetch(`${tw!.url}${at(id)}/stream`, {
      signal: abort.signal,
    });
    const reader = res.body!.getReader();
    let text = "";
    while (!text.includes("Not sent")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    abort.abort();
    return text;
  };

  it("says what the owner had queued into a run a restart ended was not sent", async () => {
    seen = [];
    await boot([says("SUMMARY: done")]);
    const id = await finished();
    await restart([calls(fauxToolCall("hold", {})), says("first answer")], () => {
      mkdirSync(join(den(), "queued"), { recursive: true });
      const note = {
        id: 999,
        text: "QUEUED NOTE",
        typed: ["QUEUED NOTE"],
        refs: [],
        origin: "owner",
      };
      writeFileSync(join(den(), "queued", `${encodeURIComponent(id)}.json`), JSON.stringify([note]));
    });
    await reply(id, "hello");
    await held();
    expect(await notSent(id)).toContain("QUEUED NOTE"); // while the turn runs: the stream replays it
    release();
    await idle(id, "first answer");
    expect(seen.join()).not.toContain("QUEUED NOTE");
  });

  it("tells the model the run is over, once, on the first accepted reply, without showing it to the owner", async () => {
    seen = [];
    await boot([says("SUMMARY: done"), says("first answer"), says("second answer")]);
    const id = await finished();
    await reply(id, "OWNER-ONE");
    await idle(id, "first answer");
    await reply(id, "OWNER-TWO");
    await idle(id, "second answer");
    expect(seen.at(-1)!.split("the scheduled run is over")).toHaveLength(2);
    const users = (await detail(id)).messages.filter((m: { role: string }) => m.role === "user").map((m: { text: string }) => m.text);
    expect(users.slice(-2)).toEqual(["OWNER-ONE", "OWNER-TWO"]);
  });

  const age = (days: number) => () => {
    const file = join(den(), "wolfd", "threads.json");
    const raw = readFileSync(file, "utf8");
    const at = new Date(Date.now() - days * 86_400_000).toISOString();
    writeFileSync(file, raw.replace(/"ownerRepliedAt":\s*"[^"]+"/, `"ownerRepliedAt":"${at}"`));
  };
  it("counts the 7 days from the owner's latest reply, not the first", async () => {
    await boot([says("SUMMARY: done"), says("first answer")]);
    const id = await finished();
    await reply(id, "one");
    await idle(id, "first answer");
    await restart([ask("Which tag?")], age(8));
    await reply(id, "ask me");
    await vi.waitFor(async () => expect(await cards()).toHaveLength(1));
    await restart([]);
    expect(await cards()).toHaveLength(1);
  });

  it("is attached at boot only when replied to in the last 7 days", async () => {
    await boot([says("SUMMARY: done"), ask("Which tag?")]);
    const id = await finished();
    await reply(id, "ask me");
    await vi.waitFor(async () => expect(await cards()).toHaveLength(1));
    await restart([], age(6));
    expect(await cards()).toHaveLength(1);
    await restart([], age(8));
    expect(await cards()).toEqual([]);
    await detail(id);
    expect(await cards()).toHaveLength(1);
  });

  it("never takes a sub-agent's report from the run, before or after the reply", async () => {
    seen = [];
    let finishKid = () => {};
    const gate = new Promise<void>((r) => (finishKid = r));
    const spawn = fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "look", name: "kid" }), { stopReason: "toolUse" });
    const step: FauxResponseStep = async (context) => {
      const text = JSON.stringify(context.messages);
      if (!text.includes("Check.")) {
        await gate;
        return fauxAssistantMessage("KID RESULT");
      }
      seen.push(text);
      if (text.includes("OWNER-ONE")) return fauxAssistantMessage(text.includes("OWNER-TWO") ? "second answer" : "first answer");
      return text.includes('"toolResult"') ? fauxAssistantMessage("SUMMARY: done") : spawn;
    };
    await boot(Array.from({ length: 8 }, () => step));
    mkdirSync(join(root!, "agent", "agents"), { recursive: true });
    writeFileSync(join(root!, "agent", "agents", "tester.md"), "---\nname: tester\ndescription: A test agent\nmodel: fast\ntools: read\n---\n\nTest.\n");
    const id = await finished();
    finishKid();
    await vi.waitFor(async () => expect((await call("GET", `${at(id)}/children`)).body.items[0]).toMatchObject({ state: "done" }));
    const requests = tw!.scripted.faux.state.callCount;
    await new Promise((r) => setTimeout(r, 200));
    expect(tw!.scripted.faux.state.callCount).toBe(requests);
    await reply(id, "OWNER-ONE");
    await idle(id, "first answer");
    await reply(id, "OWNER-TWO");
    await idle(id, "second answer");
    await new Promise((r) => setTimeout(r, 200));
    expect(seen.join()).not.toContain("KID RESULT");
    expect(tw!.scripted.faux.state.callCount).toBe(requests + 2);
  });

  it("cannot spawn a sub-agent, and is told to do the work itself", async () => {
    seen = [];
    await boot([says("SUMMARY: done"), calls(fauxToolCall("subagent", { agent: "tester", task: "look" })), says("did it myself")]);
    const id = await finished();
    await reply(id, "delegate it");
    await idle(id, "did it myself");
    expect(seen.at(-1)).toContain("Do the work yourself in this thread");
    expect((await call("GET", `${at(id)}/children`)).body.items).toEqual([]);
  });
});

describe("a system or agent message to a finished loop run", () => {
  it("is refused and starts nothing, before and after the owner replied", async () => {
    let submits = 0;
    const conv = { id: "1", submit: async () => (submits++, { messageId: "1", disposition: "queued" }) };
    const rt = new ThreadRuntime(
      { id: "w/loop-x", kind: "loop", closed: true, closedReason: "loop run finished" } as never,
      conv as never,
      { name: "w", emitWolf: () => {}, onError: () => {}, settleMs: 10 } as never,
    );
    for (const replied of [undefined, "2027-01-01T00:00:00.000Z"]) {
      rt.ownerRepliedAt = replied;
      for (const origin of ["system", "agent"] as const)
        await expect(rt.submit("note", "steer", [], { origin })).rejects.toMatchObject({ code: "thread_closed" });
    }
    expect(submits).toBe(0);
  });
});
