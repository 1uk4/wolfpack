import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definitionHash } from "@wolfpack/gateway";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seal } from "../adapters/connections.js";
import { createFocusStore } from "../adapters/focus-store.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";
import { removeThread, saveThread } from "../threads/threads.js";
import { fakeAskHub } from "./__fixtures__/ask-hub.js";
import { fakeService } from "./__fixtures__/service.js";
import { createAskFirst } from "./ask-first.js";
import { createDenStore } from "@wolfpack/connections";
import { denFolder } from "./den-folder.js";

const read = { name: "read", inputSchema: { type: "object" } };
const WAIT = { timeout: 4_000 };
const SLOW_WOLF = { timeout: 20_000 };
const WAITING = "Not run. Waiting for the owner (ask-1, expires 2026-01-02T00:00:00.000Z). Carry on; don't call again; the result will arrive here.";

let root: string;
let hub: Awaited<ReturnType<typeof fakeAskHub>>;
let service: Awaited<ReturnType<typeof fakeService>>;
let tw: TestWolf | undefined;

const rulesWith = (mode: "ask" | "allow") => {
  const rule = [{ tool: "read", hash: definitionHash(read) }];
  return {
    connections: [{ id: "cn-a", service: "other" as const, allow: mode === "allow" ? rule : [], ...(mode === "ask" ? { ask: rule } : {}) }],
    blocks: [],
  };
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ask-first-"));
  hub = await fakeAskHub();
  service = await fakeService();
  hub.rules = rulesWith("ask");
  const den = join(root, "den");
  mkdirSync(den, { recursive: true });
  const store = createDenStore(denFolder(den));
  store.open(() => {});
  store.writeMarks({});
  await store.keyPair(seal);
  store.save(
    { id: "cn-a", changeId: "ch-1", url: service.url, keyHeader: "Authorization", privateOrigin: service.origin, key: "a-service-key-0001" },
    () => {},
  );
});

afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  await hub.close();
  await service.close();
  rmSync(root, { recursive: true, force: true });
});

async function start(script: FauxResponseStep[] = []): Promise<TestWolf> {
  const listed = service.state.listed;
  tw = await startTestWolf({
    root,
    script,
    env: { WOLFPACK_HUB_URL: hub.url, WOLFPACK_HUB_TOKEN: "t" },
    services: { connect: service.connect, askPollMs: 20 },
  });
  await expect.poll(() => service.state.listed, WAIT).toBeGreaterThan(listed);
  return tw;
}
async function restart(): Promise<TestWolf> {
  await tw!.stop();
  return start();
}

type Step = [name: string, args: Record<string, unknown>];
const schema: Step = ["service_tools", { service: "cn-a", tool: "read" }];
const call: Step = ["service_call", { service: "cn-a", tool: "read", args: {} }];

async function turn(w: TestWolf, thread: string, ...steps: Step[]) {
  const before = (await w.client.getThread(thread)).messages.length;
  w.scripted.faux.setResponses([
    ...steps.map(([name, args]) => fauxAssistantMessage([fauxToolCall(name, args as never)], { stopReason: "toolUse" })),
    ...Array.from({ length: 4 }, () => fauxAssistantMessage("ok")),
  ]);
  await w.client.submit(thread, "go", { whenBusy: "reject" });
  for await (const _ of w.client.watchTurn(thread));
  const read_ = async () => (await w.client.getThread(thread)).messages.slice(before).flatMap((m) => m.tools ?? []);
  return (await read_()).map((t) => String(t.result));
}
const rowsOf = async (w: TestWolf, thread = w.home) => (await w.client.getThread(thread)).pendingCards ?? [];
const followUps = async (w: TestWolf, thread = w.home) =>
  (await w.client.getThread(thread)).messages.filter((m) => m.role === "user" && m.text.startsWith("Service call "));

describe("service_call for a tool set to ask first", SLOW_WOLF, () => {
  it("files the call, sends nothing, and shows one row naming the request only", async () => {
    const w = await start();
    const [shown, answer, again] = await turn(w, w.home, schema, call, call);
    expect(shown).toContain("needs the owner's OK for every call");
    expect([answer, again]).toEqual([WAITING, WAITING]);
    expect(service.state.calls).toBe(0);
    expect(hub.asks.size).toBe(1);
    expect(hub.asks.get("ask-1")!.action).toMatchObject({ summary: "Call read on other", emailGuests: false, argsJson: "{}" });
    expect((await rowsOf(w)).map((p) => p.card.meta)).toEqual([{ row: "tool-ask", askId: "ask-1" }]);
  });

  it("marks the tool in the list", async () => {
    const w = await start();
    const [list] = await turn(w, w.home, ["service_tools", { service: "cn-a" }]);
    expect(list).toContain("- read: (needs the owner's OK for every call)");
  });

  it("still calls directly when the rule is allow", async () => {
    hub.rules = rulesWith("allow");
    const w = await start();
    const [, answer] = await turn(w, w.home, schema, call);
    expect(answer).toContain("Done.");
    expect([service.state.calls, hub.askRequests]).toEqual([1, 0]);
  });

  it("refuses a call whose schema was not read before anything is filed", async () => {
    const w = await start();
    const [answer] = await turn(w, w.home, call);
    expect(answer).toContain("Not sent.");
    expect(hub.asks.size).toBe(0);
  });

  it("is not available in a loop thread", async () => {
    let w = await start();
    const conv = await w.wolf.engine.conversations.create({ model: { provider: w.scripted.provider, modelId: w.scripted.modelId }, tools: ["service_call"] });
    saveThread(w.wolf.config.den, {
      id: "testwolf/loop-1",
      conversationId: conv.id,
      kind: "loop",
      workItemId: "work-demo-1",
      title: "loop",
      ownerRepliedAt: new Date().toISOString(),
    });
    w = await restart();
    const [answer] = await turn(w, "testwolf/loop-1", call);
    expect(answer).toContain("service_call is not available");
    expect(hub.asks.size).toBe(0);
  });

  it("says ask first is not available on an older hub, and sends nothing", async () => {
    const w = await start();
    hub.askError = { status: 404, message: "not found" };
    const [, answer] = await turn(w, w.home, schema, call);
    expect(answer).toBe("Not run: ask first is not available on this hub, so nothing was sent.");
    expect(service.state.calls).toBe(0);
    expect(await rowsOf(w)).toEqual([]);
  });

  it("gives the hub's refusal in its words", async () => {
    const w = await start();
    hub.askError = { status: 409, message: "10 calls are already waiting" };
    const [, answer] = await turn(w, w.home, schema, call);
    expect(answer).toBe("Not run: the hub refused it: 10 calls are already waiting");
  });
});

describe("the row of a waiting call", SLOW_WOLF, () => {
  it("is gone once the call expired, before and after a restart, while a waiting one stays", async () => {
    let w = await start();
    await turn(w, w.home, schema, call, ["service_call", { service: "cn-a", tool: "read", args: { n: 2 } }]);
    const rows = async () => (await rowsOf(w)).map((p) => p.callId);
    w.scripted.faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage("noted")));
    hub.asks.get("ask-1")!.state = "expired";
    await expect.poll(rows, WAIT).toEqual(["tool-ask-ask-2"]);
    await expect.poll(async () => (await followUps(w)).length, WAIT).toBe(1);
    w = await restart();
    await expect.poll(rows, WAIT).toEqual(["tool-ask-ask-2"]);
  });

  it("cannot be answered, dismissed or submitted through the wolf, and survives a restart", async () => {
    let w = await start();
    await turn(w, w.home, schema, call);
    const callId = "tool-ask-ask-1";
    const path = { id: w.home, callId };
    const threads = w.client.v1.threads;
    await expect(threads.answerCard({ path, body: { answers: { confirm: { value: true } } } })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(threads.skipCard({ path })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(threads.submitCard({ path, body: {} })).rejects.toMatchObject({ name: "V1ClientError" });
    expect((await rowsOf(w)).map((p) => p.callId)).toEqual([callId]);
    w = await restart();
    await expect.poll(async () => (await rowsOf(w)).map((p) => p.callId), WAIT).toEqual([callId]);
    expect(hub.states()).toEqual(["pending"]);
    expect(service.state.calls).toBe(0);
  });
});

async function withFeature(w: TestWolf, id = "testwolf/feat-1"): Promise<TestWolf> {
  const conv = await w.wolf.engine.conversations.create({
    model: { provider: w.scripted.provider, modelId: w.scripted.modelId },
    tools: ["service_tools", "service_call"],
  });
  saveThread(w.wolf.config.den, { id, conversationId: conv.id, kind: "feature", workItemId: "work-demo-1", title: "Feature" });
  createFocusStore(w.wolf.config.den).set(id, { workspace: "demo", since: new Date().toISOString() });
  return restart();
}

describe("the follow-up", SLOW_WOLF, () => {
  it("arrives once in the thread that asked, also after a restart, and closes the row", async () => {
    let w = await withFeature(await start());
    const id = "testwolf/feat-1";
    await turn(w, id, schema, call, ["service_call", { service: "cn-a", tool: "read", args: { n: 2 } }]);
    w.scripted.faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage("noted")));
    hub.asks.get("ask-1")!.state = "approved";
    await expect.poll(async () => (await followUps(w, id)).length, WAIT).toBe(1);
    await expect.poll(async () => (await rowsOf(w, id)).map((p) => p.callId), WAIT).toEqual(["tool-ask-ask-2"]);
    expect(service.state.calls).toBe(1);
    expect((await followUps(w, id))[0]!.text).toContain("[tool-ask:ask-1]");
    expect(await followUps(w)).toEqual([]);
    await tw!.stop();
    const asked = hub.askRequests;
    w = await start();
    // Passes do not overlap, so a second list request means the first pass is over. Stopping waits for what it was still telling.
    await expect.poll(() => hub.askRequests, WAIT).toBeGreaterThan(asked + 1);
    w = await restart();
    expect((await followUps(w, id)).length).toBe(1);
    expect(service.state.calls).toBe(1);
  });

  it("is not sent again after a restart while it is still held behind a question", async () => {
    let w = await start();
    await turn(w, w.home, schema, call, ["service_call", { service: "cn-a", tool: "read", args: { n: 2 } }]);
    await turn(w, w.home, ["ask", { pages: [{ title: "Go", questions: [{ id: "go", ask: "Go on?", kind: "confirm" }] }] }]);
    hub.asks.get("ask-1")!.state = "declined";
    const file = join(w.wolf.config.den, "connections", "tool-asks.json");
    const entry = () => JSON.parse(readFileSync(file, "utf8")).asks[0];
    await expect.poll(() => entry().told, WAIT).toBe(true);
    await tw!.stop();
    const ledger = JSON.parse(readFileSync(file, "utf8"));
    delete ledger.asks[0].told;
    writeFileSync(file, JSON.stringify(ledger));
    const asked = hub.askRequests;
    w = await start();
    await expect.poll(() => hub.askRequests, WAIT).toBeGreaterThan(asked + 1);
    await expect.poll(() => entry().told, WAIT).toBe(true);
    w.scripted.faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage("noted")));
    const card = (await rowsOf(w)).find((p) => p.card.meta?.row !== "tool-ask")!;
    await w.client.v1.threads.skipCard({ path: { id: w.home, callId: card.callId } });
    await expect.poll(async () => (await followUps(w)).length, WAIT).toBeGreaterThan(0);
    await expect.poll(async () => (await w.client.getThread(w.home)).busy, WAIT).toBe(false);
    expect((await followUps(w)).length).toBe(1);
  });

  it("is not sent again after a restart while it is still queued behind a running turn", async () => {
    const heldReply = () => {
      let release!: () => void;
      const released = new Promise<void>((done) => (release = done));
      const step: FauxResponseStep = async (_context, options) => {
        const aborted = new Promise<void>((done) => options?.signal?.addEventListener("abort", () => done()));
        await Promise.race([released, aborted]);
        return fauxAssistantMessage("ok");
      };
      return { step, release };
    };
    let w = await start();
    await turn(w, w.home, schema, call);
    w.scripted.faux.setResponses([heldReply().step]);
    await w.client.submit(w.home, "wait", { whenBusy: "reject" });
    hub.set("declined");
    const file = join(w.wolf.config.den, "connections", "tool-asks.json");
    const entry = () => JSON.parse(readFileSync(file, "utf8")).asks[0];
    await expect.poll(() => entry().told, WAIT).toBe(true);
    expect(await followUps(w)).toEqual([]);
    await tw!.stop();
    const ledger = JSON.parse(readFileSync(file, "utf8"));
    delete ledger.asks[0].told;
    writeFileSync(file, JSON.stringify(ledger));
    const after = heldReply();
    w = await start([after.step, ...Array.from({ length: 4 }, () => fauxAssistantMessage("noted"))]);
    await expect.poll(() => entry().told, WAIT).toBe(true);
    expect(await followUps(w)).toEqual([]);
    after.release();
    let idleSince: number | undefined;
    await expect
      .poll(async () => {
        const { busy } = await w.client.getThread(w.home);
        idleSince = busy || !(await followUps(w)).length ? undefined : (idleSince ?? Date.now());
        return idleSince !== undefined && Date.now() - idleSince >= 500;
      }, WAIT)
      .toBe(true);
    expect((await followUps(w)).length).toBe(1);
  });

  it("goes home when the thread that asked is gone", async () => {
    let w = await withFeature(await start());
    await turn(w, "testwolf/feat-1", schema, call);
    expect(hub.asks.get("ask-1")!.thread).toBe("testwolf/feat-1");
    removeThread(w.wolf.config.den, "testwolf/feat-1");
    w = await restart();
    w.scripted.faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage("noted")));
    hub.set("declined");
    await expect.poll(async () => (await followUps(w)).map((m) => m.text), WAIT).toEqual([expect.stringContaining("the owner declined it")]);
  });
});

describe("a tool that is both allowed and ask first", SLOW_WOLF, () => {
  it("is listed once, filed rather than sent, and runs on the ask-first definition once allowed", async () => {
    const both = rulesWith("ask");
    both.connections[0]!.allow = [{ tool: "read", hash: "b".repeat(64) }];
    hub.rules = both;
    const w = await start();
    const [services, list, , answer] = await turn(w, w.home, ["service_tools", {}], ["service_tools", { service: "cn-a" }], schema, call);
    expect(services).toContain("1 tools switched on");
    expect(list!.match(/- read:.*\S/g)).toEqual(["- read: (needs the owner's OK for every call)"]);
    expect(answer).toBe(WAITING);
    w.scripted.faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage("noted")));
    hub.set("approved");
    await expect.poll(() => service.state.calls, WAIT).toBe(1);
  });
});

describe("filing from a turn", () => {
  const filedFrom = async (classify: () => Promise<unknown>, signal?: AbortSignal) => {
    const den = join(root, "other-den");
    mkdirSync(den, { recursive: true });
    for (const [id, conversationId] of [
      ["w/feat", "7"],
      ["w/sub", "9"],
    ] as const)
      saveThread(den, { id, conversationId, kind: "feature", workItemId: "work-demo-1", title: id });
    const threads: (string | undefined)[] = [];
    const askFirst = createAskFirst({
      den,
      asks: {
        port: ({ thread }) => ({
          file: async () => {
            threads.push(thread);
            return { id: "ask-1", message: "filed" };
          },
        }),
      },
      connections: { connection: () => ({ origin: "https://service.example" }), credential: () => ({ generation: "g", key: "k" }) },
      log: () => {},
    });
    const tool = { name: "read", hash: "a".repeat(64), definition: read };
    const c = { conversationId: "9", conversation: { classify }, signal } as unknown as Parameters<typeof askFirst>[3];
    const [result] = await askFirst({ id: "cn-a", service: "other", allow: [] }, tool, {}, c);
    return { threads, said: result.content.map((p) => (p.type === "text" ? p.text : "")).join("") };
  };

  it("files a subagent's call for the thread that owns it", async () => {
    const { threads } = await filedFrom(async () => ({ kind: "task", ownerConversationId: "7" }));
    expect(threads).toEqual(["w/feat"]);
  });

  it.each([
    ["the classification answers", async () => ({ kind: "owner" })],
    ["the classification fails", async () => Promise.reject(new Error("aborted"))],
  ])("files nothing when Stop is pressed before %s", async (_name, classify) => {
    const stop = new AbortController();
    const got = await filedFrom(async () => {
      stop.abort();
      return classify();
    }, stop.signal);
    expect(got).toEqual({ threads: [], said: "Not sent: the turn was stopped." });
  });
});
