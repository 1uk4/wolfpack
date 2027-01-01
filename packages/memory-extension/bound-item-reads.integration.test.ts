import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFocusStore, recentWorkItem } from "@wolfpack/memory";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../packages/wolfd/src/wolfd/testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../packages/wolfd/src/wolfd/testing/test-wolf.js";
import createTasksExtension, { forgetCompletions } from "./unified-tasks.js";

const ID = "work-wolfpack-feat0001";
const TASK = "work-wolfpack-task0001";
let tw: TestWolf | undefined;
let server: Server | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await tw?.stop();
  tw = undefined;
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

async function start() {
  const hub = {
    stage: "in_build",
    taskStage: "in_build",
    delay: 0,
    hang: false,
    itemReads: 0,
    taskReads: 0,
    taskReadsAtModelCall: 0,
    readsAtModelCall: 0,
    refuseStage: false,
  };
  const gate = { holding: false, held: [] as (() => void)[], expired: 0, onModelCall: () => {} };
  const replies: ReturnType<typeof fauxAssistantMessage>[] = [];
  const task = () => ({ item: { id: TASK, kind: "task", domain: "wolfpack", title: "Demo task", stage: hub.taskStage }, body: "# task" });
  server = createServer((req, res) => {
    const path = req.url!.split("?")[0]!;
    const json = (body: unknown, status = 200) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(body)));
    if (path === `/v1/work/${ID}`) {
      hub.itemReads++;
      if (hub.hang) return;
      return void json({ item: { id: ID, kind: "feature", domain: "wolfpack", title: "Demo", stage: hub.stage }, body: "# plan" });
    }
    if (path.startsWith(`/v1/work/${TASK}`)) {
      if (req.method !== "GET") {
        if (hub.refuseStage) return void json({ error: { code: "internal", message: "no", requestId: "r" } }, 500);
        hub.taskStage = "in_build";
      } else hub.taskReads++;
      const answer = task();
      if (req.method === "GET" && path === `/v1/work/${TASK}` && gate.holding)
        return void gate.held.push(() => (res.destroyed ? gate.expired++ : json(answer)));
      return void setTimeout(() => json(answer), hub.delay);
    }
    if (path === "/v1/work") return void json({ items: [] });
    json({ error: { code: "not_found", message: "no", requestId: "r" } }, 404);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const prompts: string[] = [];
  tw = await startTestWolf({
    script: Array.from({ length: 30 }, (): FauxResponseStep => (context) => {
      const answered = context.messages.findLastIndex((m) => m.role === "assistant");
      prompts.push(JSON.stringify(context.messages.slice(answered + 1)));
      hub.readsAtModelCall = hub.itemReads;
      hub.taskReadsAtModelCall = hub.taskReads;
      gate.onModelCall();
      return replies.shift() ?? fauxAssistantMessage("ok");
    }),
    env: { WORK_ENDPOINT: url, WORK_TOKEN: "t" },
    hooks: {
      extensions: ({ den, env }) => [
        adaptToDurable(createTasksExtension({}, { wolfDen: den, wolfName: "testwolf", domains: ["wolfpack"], wolfConfig: {}, env }), {
          wolfDen: den,
          wolfName: "testwolf",
        }),
      ],
    },
  });
  const thread = await tw.client.createThread("testwolf", { kind: "feature", workItemId: ID });
  const told: Record<string, string> = {};
  const send = async (id = thread.id) => {
    await tw!.client.submit(id, "go", { whenBusy: "reject" });
    for await (const _ of tw!.client.watchTurn(id));
    told[id] = (told[id] ?? "") + prompts.at(-1)!;
    return prompts.at(-1)!;
  };
  await send();
  await send();
  const now = Date.now.bind(Date);
  let skew = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now() + skew);
  const pause = () => {
    skew += 60_000;
    hub.itemReads = 0;
    hub.taskReads = 0;
  };
  const rewind = (then: number) => (skew -= Date.now() - then);
  const focus = createFocusStore(tw.wolf.config.den);
  const bound = (id = thread.id) => focus.get(id)?.itemId;
  const bindTask = (id = thread.id) => focus.set(id, { ...focus.get(thread.id)!, itemId: TASK });
  const den = tw.wolf.config.den;
  const recent = () => recentWorkItem({ endpoint: url, token: "t" }, TASK);
  const showHeader = (item: string, id = thread.id) =>
    vi.waitFor(
      async () => {
        await send(id);
        expect(told[id]).toMatch(new RegExp(`\\[${item}\\]|active_task changed \\(now ${item} `));
      },
      { timeout: 10_000, interval: 200 },
    );
  const unbindNotices = async (id = thread.id, turns = 2) => {
    let seen = "";
    for (let i = 0; i < turns; i++) seen += await send(id);
    return seen.split("active_task changed (now unbound").length - 1;
  };
  return { hub, gate, den, recent, rewind, send, showHeader, unbindNotices, pause, replies, focus, bound, bindTask, thread: thread.id };
}

const call = (name: string, args: Record<string, string | boolean>) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
async function heldAnswerLands(read: Promise<unknown>) {
  const r = (await read) as { late?: Promise<unknown> } | undefined;
  expect(r && "late" in r ? await r.late : r).toMatchObject({ id: TASK, stage: "shipped" });
  await new Promise((done) => setImmediate(done));
}

describe("reads of the bound item for one message", { timeout: 30_000 }, () => {
  it("asks the hub once before the turn, and a change announces itself on that very turn and only once", async () => {
    const { hub, send, pause } = await start();
    pause();
    hub.stage = "shipped";
    expect(await send()).toContain("Task update: stage in_build → shipped");
    expect(hub.readsAtModelCall).toBe(1);
    expect(await send()).not.toContain("Task update:");
  });

  it("waits for a hanging hub once, and still runs the turn", async () => {
    const { hub, send, pause } = await start();
    pause();
    hub.hang = true;
    expect(await send()).not.toContain("Task update:");
    expect(hub.readsAtModelCall).toBe(1);
  });

  it("runs the turn with the hub down", async () => {
    const { send, pause } = await start();
    pause();
    server!.closeAllConnections();
    server!.close();
    expect(await send()).toContain("go");
  });

  it("tells the very next turn about an unbind and a bind", async () => {
    const { send, showHeader, thread, focus } = await start();
    await showHeader(ID);
    const before = focus.get(thread)!;
    focus.set(thread, { workspace: before.workspace, since: before.since });
    expect(await send()).toContain("active_task changed (now unbound)");
    focus.set(thread, before);
    expect(await send()).toContain(`active_task changed (now ${ID}`);
  });

  it("ends the binding of a task shipped elsewhere from the title in the shared read, asking the hub once", async () => {
    const { hub, send, showHeader, pause, bound, bindTask } = await start();
    bindTask();
    await showHeader(TASK);
    pause();
    hub.taskStage = "shipped";
    const first = await send();
    expect(hub.taskReadsAtModelCall).toBe(1);
    expect(bound()).toBeUndefined();
    let all = first;
    for (let i = 0; i < 2; i++) all += await send();
    expect(all.split("active_task changed (now unbound").length - 1).toBe(1);
    expect(all).toContain('active_task changed (now unbound, \\"Demo task\\" is complete)');
  });

  it("unbinds every thread bound to a task shipped elsewhere when the hub answers after the wait, and tells each once", async () => {
    const { hub, send, showHeader, unbindNotices, pause, bound, bindTask, thread } = await start();
    const other = (await tw!.client.createThread("testwolf", { kind: "home" })).id;
    bindTask();
    bindTask(other);
    await showHeader(TASK);
    await showHeader(TASK, other);
    pause();
    hub.taskStage = "shipped";
    hub.delay = 1700;
    const first = [await send(), await send(other)];
    await vi.waitFor(() => expect([bound(thread), bound(other)]).toEqual([undefined, undefined]), { timeout: 5000 });
    hub.delay = 0;
    const told = async (id: string, earlier: string) => earlier.split("active_task changed (now unbound").length - 1 + (await unbindNotices(id));
    expect([await told(thread, first[0]!), await told(other, first[1]!)]).toEqual([1, 1]);
  });

  it("stays bound when the wolf reopens a shipped task and binds it again in the same turn", async () => {
    const { hub, send, pause, bound, bindTask, replies } = await start();
    bindTask();
    await send();
    pause();
    hub.taskStage = "shipped";
    replies.push(call("task_stage", { to: "in_build", id: TASK }), call("task_bind", { id: TASK }));
    await send();
    expect(hub.taskStage).toBe("in_build");
    await send();
    expect(bound()).toBe(TASK);
  });

  async function lateShipped() {
    const t = await start();
    t.bindTask();
    await t.send();
    t.pause();
    t.hub.taskStage = "shipped";
    t.gate.holding = true;
    t.gate.onModelCall = () => void (t.gate.holding = false);
    const release = () => ((t.gate.holding = false), t.gate.held.splice(0).forEach((answer) => answer()));
    return { ...t, release };
  }

  it("ignores a late completed answer when the wolf reopened the item while it was out", async () => {
    const { hub, gate, send, bound, recent, replies, release } = await lateShipped();
    replies.push(call("task_stage", { to: "in_build", id: TASK }));
    let calls = 0;
    let read: Promise<unknown> | undefined;
    gate.onModelCall = () => ((gate.holding = false), void (++calls === 1 ? (read = recent()) : calls === 2 && release()));
    await send();
    await heldAnswerLands(read!);
    expect(hub.taskStage).toBe("in_build");
    expect(bound()).toBe(TASK);
  });

  it("ignores a late completed answer when the item was unbound and bound again while it was out", async () => {
    const { hub, send, bound, recent, focus, thread, release } = await lateShipped();
    await send();
    const read = recent();
    const binding = focus.get(thread)!;
    focus.set(thread, { workspace: binding.workspace, since: binding.since });
    focus.set(thread, { ...binding, since: "2031-01-01T00:00:00.000Z" });
    hub.taskStage = "in_build";
    release();
    await heldAnswerLands(read);
    expect(bound()).toBe(TASK);
  });

  it("ignores an answer to its own read that is older than the wolf's write", async () => {
    const { hub, gate, den, send, bound, bindTask, replies } = await start();
    bindTask();
    await send();
    gate.onModelCall = () => {
      gate.onModelCall = () => {};
      forgetCompletions(den, [TASK]);
      hub.taskStage = "shipped";
      gate.holding = true;
    };
    replies.push(call("task_query", { current: true }));
    const turn = send();
    await vi.waitFor(() => expect(gate.held.length).toBeGreaterThan(0), { interval: 5 });
    forgetCompletions(den, [TASK]);
    hub.taskStage = "in_build";
    gate.holding = false;
    gate.held.splice(0).forEach((answer) => answer());
    await turn;
    expect(gate.expired).toBe(0);
    expect(bound()).toBe(TASK);
  });

  it.each([
    ["task_claim", { id: TASK }, false],
    ["task_stage", { id: TASK, to: "shipped" }, false],
    ["task_stage", { id: TASK, to: "in_review" }, true],
  ] as const)("drops the shared read after %s %o (write refused: %s)", async (name, args, refused) => {
    const { hub, send, bindTask, replies, recent, rewind } = await start();
    bindTask();
    await send();
    expect(await recent()).toMatchObject({ id: TASK });
    const read = Date.now();
    hub.refuseStage = refused;
    replies.push(call(name, args));
    await send();
    rewind(read);
    expect(await recent()).toBeUndefined();
  });
});
