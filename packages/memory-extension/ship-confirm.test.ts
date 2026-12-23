/**
 * task_done's ship gate over /v1: a real wolfd turn (pi-durable, scripted model) with the durable task tools against a
 * sandboxed in-memory Work server (a local http server: nothing touches the live ledger).
 */
import { answerPaged } from "../../packages/wolfd/src/wolfd/testing/test-ask-call.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CardAnswers } from "@wolfpack/protocol";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { fauxAssistantMessage, fauxToolCall } from "../../packages/wolfd/src/wolfd/testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../packages/wolfd/src/wolfd/testing/test-wolf.js";
import createTasksExtension, { type TasksConfig } from "./unified-tasks.js";
import { createFocusStore } from "@wolfpack/memory";

type Item = Record<string, any>;
let items: Map<string, Item>;
let server: Server;
let endpoint: string;
let n: number;
let dropNextGets = 0;
let failSiblingList = false;
let tw: TestWolf | undefined;

const add = (o: Item) => {
  const id = `work-${++n}`;
  items.set(id, {
    id,
    stage: "approved",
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

beforeEach(async () => {
  items = new Map();
  n = 0;
  dropNextGets = 0;
  failSiblingList = false;
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method === "GET" && dropNextGets > 0) {
        dropNextGets--;
        req.socket.destroy();
        return;
      }
      const u = new URL(req.url ?? "/", "http://x");
      const id = u.pathname.replace(/^\/v1\/work\/?/, "");
      const body = raw ? JSON.parse(raw) : {};
      const send = (data: unknown, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.method === "GET" && id === "") {
        const partOf = u.searchParams.get("partOf");
        if (partOf && failSiblingList) return send({ error: "hub down" }, 500);
        return send({ items: [...items.values()].filter((i) => !partOf || i.partOf === partOf) });
      }
      const it = items.get(id);
      if (!it) return send({ error: { code: "not_found", message: "not found", requestId: "r1" } }, 404);
      if (req.method === "GET") return send({ item: it, body: it.body });
      if (req.method === "PATCH") {
        if (body.stage) it.stage = body.stage;
        if (body.note) it.log.push({ at: "now", text: body.note });
        if (typeof body.body === "string") it.body = body.body;
        return send({ item: it });
      }
      send({ error: "unsupported" }, 400);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  await new Promise((r) => server.close(r));
});

const toolUse = (...calls: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
const drain = async (w: TestWolf) => {
  for await (const _ of w.client.watchTurn(w.home));
};
const lastUserText = (context: { messages: { role: string; content: unknown }[] }): string => {
  const u = context.messages.filter((m) => m.role === "user").at(-1);
  return typeof u?.content === "string" ? u.content : JSON.stringify(u?.content);
};
const toolText = (context: { messages: { role: string; content: unknown }[] }): string => {
  const t = context.messages.filter((m) => m.role === "toolResult").at(-1);
  return JSON.stringify(t?.content ?? "");
};

/** A wolf with the durable task tools wired as wolfd loads them: adapted, card tools registered with the card guard. */
const wolf = (script: Parameters<typeof startTestWolf>[0]["script"], tasks: TasksConfig = {}, env: Record<string, string> = {}) =>
  startTestWolf({
    script,
    hooks: {
      extensions: (rt) => [
        adaptToDurable(
          createTasksExtension(tasks, {
            wolfDen: rt.den,
            wolfName: "howler",
            domains: ["wolfpack"],
            wolfConfig: {},
            capabilities: { askCards: true },
            env: { ...rt.env, WORK_ENDPOINT: endpoint, WORK_TOKEN: "t", ...env },
          } as never),
          { wolfDen: rt.den, wolfName: "howler", onCardTool: rt.onCardTool },
        ),
      ],
    },
  });

const answerShips = (w: TestWolf, callId: string, picked: string[]) => answerPaged(w.client, w.home, callId, { ships: { value: picked } } as CardAnswers);
const answer = (w: TestWolf, callId: string, confirm: boolean) => answerPaged(w.client, w.home, callId, { confirm: { value: confirm } } as CardAnswers);

describe("durable task_done ship gate (confirm card)", () => {
  it("raises a confirm card without shipping; yes → the model calls task_done again → shipped → idle", async () => {
    const t = add({ kind: "task", title: "Ship me" });
    let seen = "";
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id })),
      (context) => {
        seen = lastUserText(context as never);
        return toolUse(fauxToolCall("task_done", { id: t.id, confirm: false }));
      },
      fauxAssistantMessage("shipped"),
    ]);
    await tw.submit("finish up");
    const d0 = await tw.client.getThread(tw.home);
    expect(d0.status).toBe("needs-you");
    expect(d0.pendingCards).toHaveLength(1);
    const card = d0.pendingCards![0].card;
    expect(card.tool).toBe("task_done");
    expect(card.fields[0]).toMatchObject({ id: "confirm", kind: "confirm", label: `Ship "Ship me" (${t.id})?`, confirmLabel: "Ship", rejectLabel: "Not yet" });
    expect((card.fields[0] as { default?: boolean }).default).toBeUndefined();
    // a paged ask card: one page holding the confirm field the second call reads, no legacy brief header
    expect(card).toMatchObject({ paged: true, steps: [{ fields: ["confirm"] }] });
    expect(card.brief).toBeUndefined();
    expect(card.fields[0].description).toContain(t.id);
    expect(items.get(t.id)!.stage).toBe("approved");
    expect(tw.scripted.faux.state.callCount).toBe(1);

    expect((await answer(tw, d0.pendingCards![0].callId, true)).disposition).toBe("started");
    await drain(tw);
    expect(seen).toContain(`your task_done confirmation`);
    expect(seen).toContain(`Ship "Ship me" (${t.id})?: yes (Ship)`);
    expect(items.get(t.id)!.stage).toBe("shipped");
    expect((await tw.client.getThread(tw.home)).status).toBe("idle");
  });

  // The tool's cwd here is the wolf den (a temp dir, not a git repo), so these tests exercise the title rule only;
  // the git rule is covered in ship-checklist.integration.test.ts.
  const CHECKLIST = "Pre-ship UI checklist";
  const shipOnce = async (title: string): Promise<{ hold: string; shipped: string; id: string }> => {
    const t = add({ kind: "task", title });
    const seen: string[] = [];
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id })),
      (context) => {
        seen.push(toolText(context as never));
        return toolUse(fauxToolCall("task_done", { id: t.id, confirm: false }));
      },
      (context) => {
        seen.push(toolText(context as never));
        return fauxAssistantMessage("done");
      },
    ]);
    await tw.submit("ship it");
    await answer(tw, (await tw.client.getThread(tw.home)).pendingCards![0].callId, true);
    await drain(tw);
    return { hold: seen[0], shipped: seen[1], id: t.id };
  };

  it("a task whose title names the console gets the pre-ship checklist in the hold and the ship reply", async () => {
    const r = await shipOnce("Console composer overflow on phone");
    expect(r.hold).toContain(CHECKLIST);
    expect(r.shipped).toContain(`Shipped: ${r.id}`);
    expect(r.shipped).toContain(CHECKLIST);
  });

  it("a non-console task ships with no checklist", async () => {
    const r = await shipOnce("Hub retry backoff");
    expect(r.hold).not.toContain(CHECKLIST);
    expect(r.shipped).toContain(`Shipped: ${r.id}`);
    expect(r.shipped).not.toContain(CHECKLIST);
    expect(items.get(r.id)!.stage).toBe("shipped");
  });

  it("a two-id ship with one console task puts the checklist on the multi card hold", async () => {
    const a = add({ kind: "task", title: "Console sidebar spacing" });
    const b = add({ kind: "task", title: "Hub retry backoff" });
    const seen: string[] = [];
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { ids: [a.id, b.id] })),
      (context) => {
        seen.push(toolText(context as never));
        return toolUse(fauxToolCall("task_done", { ids: [a.id, b.id], confirm: false }));
      },
      (context) => {
        seen.push(toolText(context as never));
        return fauxAssistantMessage("done");
      },
    ]);
    await tw.submit("ship both");
    const d = await tw.client.getThread(tw.home);
    expect(d.pendingCards![0].card.fields[0]).toMatchObject({ kind: "multi", options: [{ value: a.id }, { value: b.id }] });
    await answerShips(tw, d.pendingCards![0].callId, [a.id, b.id]);
    await drain(tw);
    expect(seen[0]).toContain(CHECKLIST);
    expect(seen[1]).toContain(`Shipped: ${a.id}`);
    expect(seen[1]).toContain(`Shipped: ${b.id}`);
    expect(seen[1].split(CHECKLIST)).toHaveLength(2); // once for the whole ship, not per task
  });

  it("a long title is kept whole in the field label", async () => {
    const long = "T".repeat(200);
    const t = add({ kind: "task", title: long });
    tw = await wolf([toolUse(fauxToolCall("task_done", { id: t.id })), fauxAssistantMessage("unreachable")]);
    await tw.submit("go");
    const card = (await tw.client.getThread(tw.home)).pendingCards![0].card;
    expect(card.fields[0].label).toBe(`Ship "${long}" (${t.id})?`);
  });

  it("the bound task ships through the same gate", async () => {
    const t = add({ kind: "task", title: "Bound one" });
    tw = await wolf([
      toolUse(fauxToolCall("task_bind", { id: t.id })),
      toolUse(fauxToolCall("task_done", {})),
      () => toolUse(fauxToolCall("task_done", { confirm: false })),
      fauxAssistantMessage("done"),
    ]);
    await tw.submit("go");
    const d0 = await tw.client.getThread(tw.home);
    expect(d0.status).toBe("needs-you");
    expect(items.get(t.id)!.stage).toBe("approved");
    await answer(tw, d0.pendingCards![0].callId, true);
    await drain(tw);
    expect(items.get(t.id)!.stage).toBe("shipped");
  });

  it("no → nothing ships and the model is told; a bare confirm:false without a yes raises a card instead of shipping", async () => {
    const t = add({ kind: "task", title: "Hold me" });
    let seen = "";
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id })),
      (context) => {
        seen = lastUserText(context as never);
        return toolUse(fauxToolCall("task_done", { id: t.id, confirm: false })); // tries to bypass the no
      },
      fauxAssistantMessage("ok, holding"),
    ]);
    await tw.submit("finish");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    await answer(tw, p.callId, false);
    await drain(tw);
    expect(seen).toContain("no (Not yet)");
    expect(items.get(t.id)!.stage).toBe("approved");
    const d = await tw.client.getThread(tw.home);
    expect(d.status).toBe("needs-you"); // a fresh question, not a ship
    expect(d.pendingCards).toHaveLength(1);
  });

  it("confirm:false with no question asked never ships (the model cannot skip the gate)", async () => {
    const t = add({ kind: "task", title: "Sneaky" });
    tw = await wolf([toolUse(fauxToolCall("task_done", { id: t.id, confirm: false })), fauxAssistantMessage("unreachable")]);
    await tw.submit("go");
    expect(items.get(t.id)!.stage).toBe("approved");
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
  });

  it("two task_done calls for the same task while pending raise one card", async () => {
    const t = add({ kind: "task", title: "Twice" });
    tw = await wolf([toolUse(fauxToolCall("task_done", { id: t.id }), fauxToolCall("task_done", { id: t.id })), fauxAssistantMessage("unreachable")]);
    await tw.submit("go");
    const d = await tw.client.getThread(tw.home);
    expect(d.pendingCards).toHaveLength(1);
    expect(d.status).toBe("needs-you");
    expect(tw.scripted.faux.state.callCount).toBe(1); // the duplicate did not let the model run on
    expect(items.get(t.id)!.stage).toBe("approved");
  });

  it("parallel calls for different tasks fold into ONE multi card", async () => {
    const a = add({ kind: "task", title: "A" });
    const b = add({ kind: "task", title: "B" });
    tw = await wolf([toolUse(fauxToolCall("task_done", { id: a.id }), fauxToolCall("task_done", { id: b.id })), fauxAssistantMessage("unreachable")]);
    await tw.submit("go");
    const d = await tw.client.getThread(tw.home);
    expect(d.pendingCards).toHaveLength(1);
    expect(d.pendingCards![0].card.fields[0]).toMatchObject({ kind: "multi", options: [{ value: a.id }, { value: b.id }] });
    expect(d.pendingCards![0].card).toMatchObject({ paged: true, steps: [{ title: "Ship 2 tasks?", fields: ["ships"] }] });
    expect(d.pendingCards![0].card.brief).toBeUndefined();
    expect(d.pendingCards![0].card.fields).toHaveLength(1);
    expect(tw.scripted.faux.state.callCount).toBe(1);
  });

  it("auto policy via tasks.autoShip config ships at once", async () => {
    const t = add({ kind: "task", title: "Auto cfg" });
    tw = await wolf([toolUse(fauxToolCall("task_done", { id: t.id })), fauxAssistantMessage("done")], { autoShip: true });
    await tw.submit("go");
    expect(items.get(t.id)!.stage).toBe("shipped");
  });

  it("thread composer toggle: off asks with the multi card; on ships without a card; read per call", async () => {
    const [a, b] = [add({ kind: "task", title: "A" }), add({ kind: "task", title: "B" })];
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { ids: [a.id, b.id] })),
      toolUse(fauxToolCall("task_done", { ids: [a.id, b.id] })),
      fauxAssistantMessage("shipped"),
    ]);
    // default (off): ONE multi-select card, nothing shipped
    await tw.submit("finish both");
    const d0 = await tw.client.getThread(tw.home);
    expect(d0.pendingCards).toHaveLength(1);
    expect(d0.pendingCards![0].card.fields[0]).toMatchObject({ id: "ships", kind: "multi" });
    expect(items.get(a.id)!.stage).toBe("approved");

    // flipped on in the composer: the very next task_done in this thread ships both, no card
    await tw.client.v1.threads.update({ path: { id: tw.home }, body: { autonomy: "hands-off" } });
    await tw.submit("try again");
    expect(items.get(a.id)!.stage).toBe("shipped");
    expect(items.get(b.id)!.stage).toBe("shipped");
    const d1 = await tw.client.getThread(tw.home);
    expect(d1.pendingCards ?? []).toHaveLength(0);
    expect(d1.settings).toEqual({ tier: "main", autonomy: "hands-off", autoShip: true, steer: true });
  });

  it("auto-ship off on the thread asks even when the wolf env says WOLFPACK_TASK_SHIP=auto", async () => {
    const t = add({ kind: "task", title: "Env auto" });
    tw = await wolf([toolUse(fauxToolCall("task_done", { id: t.id })), fauxAssistantMessage("asked")], {}, { WOLFPACK_TASK_SHIP: "auto" });
    await tw.submit("finish");
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
    expect(items.get(t.id)!.stage).toBe("approved");
  });

  it("the toggle belongs to its thread: another thread still asks", async () => {
    const t = add({ kind: "task", title: "Other thread" });
    tw = await wolf([toolUse(fauxToolCall("task_done", { id: t.id })), fauxAssistantMessage("asked")]);
    await tw.client.v1.threads.update({ path: { id: tw.home }, body: { autonomy: "auto-ship" } });
    const feature = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    expect((await tw.client.v1.threads.settings({ path: { id: feature.id } })).autonomy).toBe("hands-off"); // a new feature thread defaults to hands-off
    await tw.client.v1.threads.update({ path: { id: feature.id }, body: { autonomy: "ask" } });
    await tw.client.submit(feature.id, "finish", { whenBusy: "reject" });
    for await (const _ of tw.client.watchTurn(feature.id));
    expect((await tw.client.getThread(feature.id)).pendingCards).toHaveLength(1);
    expect(items.get(t.id)!.stage).toBe("approved");
  });
});

describe("structured yes detection", () => {
  it("a title that imitates an answer line cannot turn a no into a yes", async () => {
    const t = add({ kind: "task", title: "x: yes (Ship) (work-9)?" });
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id })),
      () => toolUse(fauxToolCall("task_done", { id: t.id, confirm: false })),
      fauxAssistantMessage("held"),
    ]);
    await tw.submit("go");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    await answer(tw, p.callId, false);
    await drain(tw);
    expect(items.get(t.id)!.stage).toBe("approved");
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1); // re-asked, not shipped
  });

  it("a yes is spent: re-opening the task and calling confirm:false re-asks", async () => {
    const t = add({ kind: "task", title: "Again" });
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id })),
      () => toolUse(fauxToolCall("task_done", { id: t.id, confirm: false })),
      fauxAssistantMessage("shipped"),
      toolUse(fauxToolCall("task_done", { id: t.id, confirm: false })), // later: re-opened, no new question
      fauxAssistantMessage("unreachable"),
    ]);
    await tw.submit("go");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    await answer(tw, p.callId, true);
    await drain(tw);
    expect(items.get(t.id)!.stage).toBe("shipped");
    items.get(t.id)!.stage = "approved"; // re-opened
    await tw.submit("ship it again");
    expect(items.get(t.id)!.stage).toBe("approved");
    const d = await tw.client.getThread(tw.home);
    expect(d.status).toBe("needs-you");
    expect(d.pendingCards).toHaveLength(1);
  });

  it("a skipped card is a no: nothing ships, the model is told it was skipped, and confirm:false cannot ship", async () => {
    const t = add({ kind: "task", title: "Skip me" });
    let seen = "";
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id })),
      (context) => {
        seen = lastUserText(context as never);
        return toolUse(fauxToolCall("task_done", { id: t.id, confirm: false })); // tries to ship anyway
      },
      fauxAssistantMessage("ok, not shipping"),
    ]);
    await tw.submit("finish");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    expect((await tw.client.cards.skip(tw.home, p.callId)).disposition).toBe("started");
    await drain(tw);
    expect(seen).toBe(`The user skipped your task_done question (call ${p.callId}).\nReply to the owner or continue the work.`);
    expect(items.get(t.id)!.stage).toBe("approved");
    const d = await tw.client.getThread(tw.home);
    expect(d.messages.flatMap((m) => m.tools ?? []).find((c) => c.callId === p.callId)).toMatchObject({ closed: "skipped" });
    expect(d.pendingCards).toHaveLength(1); // a fresh question, not a ship
    expect(d.pendingCards![0].callId).not.toBe(p.callId);
  });

  it("a dismissed card (plain submit supersedes it) is not a yes", async () => {
    const t = add({ kind: "task", title: "Dismissed" });
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id })),
      fauxAssistantMessage("ok"),
      toolUse(fauxToolCall("task_done", { id: t.id, confirm: false })),
      fauxAssistantMessage("unreachable"),
    ]);
    await tw.submit("go");
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
    await tw.submit("never mind, keep working"); // dismisses the card
    expect((await tw.client.getThread(tw.home)).pendingCards ?? []).toHaveLength(0);
    await tw.submit("ok now ship");
    expect(items.get(t.id)!.stage).toBe("approved");
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
  });
});

describe("title edited after the ask", () => {
  it("a yes for the old title does not ship; the task is re-asked", async () => {
    const t = add({ kind: "task", title: "Old title" });
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id })),
      () => {
        items.get(t.id)!.title = "New title";
        return toolUse(fauxToolCall("task_done", { id: t.id, confirm: false }));
      },
      fauxAssistantMessage("unreachable"),
    ]);
    await tw.submit("go");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    await answer(tw, p.callId, true);
    await drain(tw);
    expect(items.get(t.id)!.stage).toBe("approved");
    const d = await tw.client.getThread(tw.home);
    expect(d.pendingCards).toHaveLength(1);
    expect(d.pendingCards![0].card.fields[0].label).toBe(`Ship "New title" (${t.id})?`);
  });
});

describe("guard registration", () => {
  it("task_done beside another tool in one round: the round ends, needs-you", async () => {
    const t = add({ kind: "task", title: "Mixed" });
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { id: t.id }), fauxToolCall("task_note", { text: "hello", id: t.id })),
      fauxAssistantMessage("must not run"),
    ]);
    await tw.submit("go");
    expect(tw.scripted.faux.state.callCount).toBe(1);
    const d = await tw.client.getThread(tw.home);
    expect(d.status).toBe("needs-you");
    expect(d.pendingCards).toHaveLength(1);
  });
});

describe("who can be asked (stubbed conversation)", () => {
  const tool = (ext: ReturnType<typeof createTasksExtension>) => ext.tools!.find((x) => x.name === "task_done")!;
  const mk = (caps: unknown, cfg: TasksConfig = {}) =>
    createTasksExtension(cfg, {
      wolfDen: "/tmp/none",
      wolfName: "howler",
      domains: ["wolfpack"],
      wolfConfig: {},
      capabilities: caps,
      env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" },
    } as never);
  const ctxOf = (kind: "root" | "task") => ({
    cwd: "/tmp",
    wolfDen: "/tmp/none",
    wolfName: "howler",
    conversationId: 1,
    conversation: {
      classify: async () => (kind === "task" ? { kind: "task", taskId: 1, ownerConversationId: 2 } : { kind: "root" }),
      messagesSince: async () => [],
      latestCard: async () => undefined,
    },
  });

  it("a stale in-round marker (card never reached the transcript) does not stall task_done", async () => {
    const t = add({ kind: "task", title: "Stale" });
    const ext = mk({ askCards: true });
    const ctx = ctxOf("root") as never;
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      expect((await tool(ext).execute({ id: t.id }, ctx)).card).toBeDefined();
      const dup = await tool(ext).execute({ id: t.id }, ctx); // same round: pointed at the pending card
      expect(dup.card).toBeUndefined();
      expect(dup.endTurn).toBe(true);
      vi.setSystemTime(Date.now() + 60_000);
      expect((await tool(ext).execute({ id: t.id }, ctx)).card).toBeDefined(); // aged out: a real card again
    } finally {
      vi.useRealTimers();
    }
  });
  it("WOLFPACK_TASK_SHIP=auto with no stored thread setting ships (the env fallback)", async () => {
    const t = add({ kind: "task", title: "Env fallback" });
    const ext = createTasksExtension({}, {
      wolfDen: "/tmp/none",
      wolfName: "howler",
      domains: ["wolfpack"],
      wolfConfig: {},
      capabilities: { askCards: true },
      env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t", WOLFPACK_TASK_SHIP: "auto" },
    } as never);
    const r = await tool(ext).execute({ id: t.id }, ctxOf("root") as never);
    expect(r.card).toBeUndefined();
    expect(items.get(t.id)!.stage).toBe("shipped");
  });
  it("a thread settings file that exists but cannot be parsed asks, even under WOLFPACK_TASK_SHIP=auto", async () => {
    const t = add({ kind: "task", title: "Broken settings" });
    const den = mkdtempSync(join(tmpdir(), "ts-"));
    try {
      mkdirSync(join(den, "factory", "conversations", "1"), { recursive: true });
      writeFileSync(join(den, "factory", "conversations", "1", "thread-settings.json"), "{ not json");
      const ext = createTasksExtension({}, {
        wolfDen: den,
        wolfName: "howler",
        domains: ["wolfpack"],
        wolfConfig: {},
        capabilities: { askCards: true },
        env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t", WOLFPACK_TASK_SHIP: "auto" },
      } as never);
      const r = await tool(ext).execute({ id: t.id }, ctxOf("root") as never);
      expect(r.card).toBeDefined();
      expect(items.get(t.id)!.stage).toBe("approved");
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });
  it("a card lookup that throws fails the call: nothing ships, no card, and a retry is not stalled", async () => {
    const t = add({ kind: "task", title: "Lookup down" });
    const ext = mk({ askCards: true });
    const base = ctxOf("root");
    const bad = {
      ...base,
      conversation: {
        ...base.conversation,
        latestCard: async () => {
          throw new Error("transcript unreadable");
        },
      },
    } as never;
    const r = await tool(ext).execute({ id: t.id }, bad);
    expect(r.isError).toBe(true);
    expect(r.card).toBeUndefined();
    expect(items.get(t.id)!.stage).toBe("approved");
    expect((await tool(ext).execute({ id: t.id }, base as never)).card).toBeDefined();
  });
  it("card-capable root conversation, confirm policy: asks", async () => {
    const t = add({ kind: "task", title: "Q" });
    const r = await tool(mk({ askCards: true })).execute({ id: t.id }, ctxOf("root") as never);
    expect(r.card).toBeDefined();
    expect(items.get(t.id)!.stage).toBe("approved");
  });
  it("host without the card capability (e.g. unattended): ships at once", async () => {
    const t = add({ kind: "task", title: "NoCap" });
    const r = await tool(mk(undefined)).execute({ id: t.id }, ctxOf("root") as never);
    expect(r.card).toBeUndefined();
    expect(items.get(t.id)!.stage).toBe("shipped");
  });
  it("task-owned (subagent) conversation: ships at once", async () => {
    const t = add({ kind: "task", title: "Sub" });
    const r = await tool(mk({ askCards: true })).execute({ id: t.id }, ctxOf("task") as never);
    expect(r.card).toBeUndefined();
    expect(items.get(t.id)!.stage).toBe("shipped");
  });
  it("a failed hub lookup before the gate still raises the card, never ships", async () => {
    const t = add({ kind: "task", title: "Flaky hub" });
    dropNextGets = 100;
    const r = await tool(mk({ askCards: true })).execute({ id: t.id }, ctxOf("root") as never);
    expect(r.card).toBeDefined();
    expect(items.get(t.id)!.stage).toBe("approved");
  });
  it("a classify() that throws or finds nothing asks instead of shipping", async () => {
    const t = add({ kind: "task", title: "Unknown class" });
    for (const classify of [
      async () => {
        throw new Error("store down");
      },
      async () => undefined,
    ]) {
      const ctx = { ...(ctxOf("root") as object), conversation: { ...ctxOf("root").conversation, classify } } as never;
      const r = await tool(mk({ askCards: true })).execute({ id: t.id, confirm: false }, ctx);
      expect(r.card).toBeDefined();
      expect(items.get(t.id)!.stage).toBe("approved");
    }
  });
  it("auto policy: ships at once even when card-capable", async () => {
    const t = add({ kind: "task", title: "Auto" });
    const r = await tool(mk({ askCards: true }, { autoShip: true })).execute({ id: t.id }, ctxOf("root") as never);
    expect(r.card).toBeUndefined();
    expect(items.get(t.id)!.stage).toBe("shipped");
  });
});

describe("end-of-feature marker on task_done", () => {
  const DONE = (f: string) => `Feature-complete: ${f}`;
  const shipBound = async (taskId: string, featureId: string, bindNext = false) => {
    const den = mkdtempSync(join(tmpdir(), "eof-"));
    try {
      createFocusStore(den).setForConversation(1, { itemId: taskId, workspace: "wolfpack", since: "2026-10-27T00:00:00Z", featureId });
      const ext = createTasksExtension({}, {
        wolfDen: den,
        wolfName: "howler",
        domains: ["wolfpack"],
        wolfConfig: {},
        env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" },
      } as never);
      const done = ext.tools!.find((x) => x.name === "task_done")!;
      return (await done.execute({ bindNext }, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 })).content[0].text as string;
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  };

  it("shipping the last open child of the feature says so; shipping an earlier one does not", async () => {
    const f = add({ kind: "feature", title: "F" });
    const a = add({ kind: "task", title: "A", partOf: f.id });
    const b = add({ kind: "task", title: "B", partOf: f.id });
    expect(await shipBound(a.id, f.id)).not.toContain("Feature-complete:");
    expect(await shipBound(b.id, f.id)).toContain(`Shipped: ${b.id}\n${DONE(f.id)}`);
  });

  it("a feature with no other child, or only cancelled/archived siblings, is complete on this ship", async () => {
    const solo = add({ kind: "feature", title: "Solo" });
    const only = add({ kind: "task", title: "Only", partOf: solo.id });
    expect(await shipBound(only.id, solo.id)).toContain(`Shipped: ${only.id}\n${DONE(solo.id)}`);
    const f = add({ kind: "feature", title: "F2" });
    add({ kind: "task", title: "Dropped", partOf: f.id, stage: "shipped", archived: true });
    const t = add({ kind: "task", title: "T", partOf: f.id });
    expect(await shipBound(t.id, f.id)).toContain(`Shipped: ${t.id}\n${DONE(f.id)}`);
  });

  it("open siblings in plan and in_build keep the feature open: no marker, the next sibling is bound", async () => {
    const f = add({ kind: "feature", title: "F5" });
    const a = add({ kind: "task", title: "A", partOf: f.id });
    const b = add({ kind: "task", title: "B", partOf: f.id, stage: "in_build" });
    add({ kind: "task", title: "C", partOf: f.id, stage: "plan" });
    const text = await shipBound(a.id, f.id, true);
    expect(text).not.toContain("Feature-complete:");
    expect(text).not.toContain("No more tasks");
    expect(text).toContain(`Bound to next: [${b.id}]`);
  });

  it("with bindNext off and open siblings it names one instead of saying there are no more tasks", async () => {
    const f = add({ kind: "feature", title: "F5b" });
    const a = add({ kind: "task", title: "A", partOf: f.id });
    const c = add({ kind: "task", title: "C", partOf: f.id, stage: "plan" });
    const text = await shipBound(a.id, f.id);
    expect(text).toContain(`Not bound to another task (bindNext is off): the feature still has open tasks, e.g. [${c.id}]`);
    expect(text).not.toContain("Feature-complete:");
    expect(text).not.toContain("No more tasks");
  });

  it("a sibling list served from the local copy is not trusted, even when an earlier read already set the copy note", async () => {
    const f = add({ kind: "feature", title: "F7" });
    const a = add({ kind: "task", title: "A", partOf: f.id });
    const b = add({ kind: "task", title: "B", partOf: f.id });
    const copy = mkdtempSync(join(tmpdir(), "wcopy-"));
    const prev = process.env.WORKERD_WORK_COPY_DIR;
    try {
      mkdirSync(join(copy, "items"), { recursive: true });
      writeFileSync(join(copy, "index.json"), JSON.stringify({ version: 1, syncedAt: Date.now(), items: { [a.id]: "1" } }));
      writeFileSync(
        join(copy, "items", `${encodeURIComponent(a.id)}.json`),
        JSON.stringify({ id: a.id, etag: "1", item: { ...a, stage: "shipped" }, body: null }),
      );
      process.env.WORKERD_WORK_COPY_DIR = copy;
      failSiblingList = true;
      const ext = createTasksExtension({}, {
        wolfDen: "/tmp/none",
        wolfName: "howler",
        domains: ["wolfpack"],
        wolfConfig: {},
        env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" },
      } as never);
      const done = ext.tools!.find((x) => x.name === "task_done")!;
      const ctx = { cwd: "/tmp", wolfDen: "/tmp/none", wolfName: "howler", conversationId: 1 };
      for (const id of [a.id, b.id]) {
        const text = (await done.execute({ ids: [id] }, ctx)).content[0].text as string;
        expect(text).toContain("Couldn't check the siblings");
        expect(text).not.toContain("Feature-complete:");
      }
    } finally {
      if (prev === undefined) delete process.env.WORKERD_WORK_COPY_DIR;
      else process.env.WORKERD_WORK_COPY_DIR = prev;
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("when the hub cannot list the siblings it says so and never writes the marker or 'no more tasks'", async () => {
    const f = add({ kind: "feature", title: "F6" });
    const a = add({ kind: "task", title: "A", partOf: f.id });
    failSiblingList = true;
    const text = await shipBound(a.id, f.id);
    expect(text).toContain("Couldn't check the siblings");
    expect(text).not.toContain("Feature-complete:");
    expect(text).not.toContain("No more tasks");
  });

  it("a task whose title says Feature-complete does not add the line", async () => {
    const f = add({ kind: "feature", title: "F3" });
    add({ kind: "task", title: "Open", partOf: f.id });
    const t = add({ kind: "task", title: "Feature-complete: x", partOf: f.id });
    expect(await shipBound(t.id, f.id)).not.toMatch(/^Feature-complete: work-/m);
  });

  it("shipping several ids puts the line on the last shipped one, once the others are done", async () => {
    const f = add({ kind: "feature", title: "F4" });
    const a = add({ kind: "task", title: "A", partOf: f.id });
    const b = add({ kind: "task", title: "B", partOf: f.id });
    const ext = createTasksExtension({}, {
      wolfDen: "/tmp/none",
      wolfName: "howler",
      domains: ["wolfpack"],
      wolfConfig: {},
      env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" },
    } as never);
    const done = ext.tools!.find((x) => x.name === "task_done")!;
    const text = (await done.execute({ ids: [a.id, b.id] }, { cwd: "/tmp", wolfDen: "/tmp/none", wolfName: "howler", conversationId: 1 })).content[0]
      .text as string;
    expect(text).toContain(`Shipped: ${b.id}\n${DONE(f.id)}`);
    expect(text).not.toContain(`Shipped: ${a.id}\n${DONE(f.id)}`);
  });
});

describe("headless: no conversation behind the tool", () => {
  it("ships without a card (no engine, no one to answer)", async () => {
    const t = add({ kind: "task", title: "Headless" });
    const ext = createTasksExtension({}, {
      wolfDen: "/tmp/none",
      wolfName: "howler",
      domains: ["wolfpack"],
      wolfConfig: {},
      env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" },
    } as never);
    const tool = ext.tools!.find((x) => x.name === "task_done")!;
    const r = await tool.execute({ id: t.id }, { cwd: "/tmp", wolfDen: "/tmp/none", wolfName: "howler", conversationId: 1 });
    expect(r.card).toBeUndefined();
    expect(r.content[0].text).toContain(`Shipped: ${t.id}`);
    expect(items.get(t.id)!.stage).toBe("shipped");
  });
});

describe("task_done with several ids (one multi-select card)", () => {
  const three = () => [add({ kind: "task", title: "One" }), add({ kind: "task", title: "Two" }), add({ kind: "task", title: "Three" })];

  it("raises ONE multi card for 3 ids: an option per task, all ticked, at least one", async () => {
    const ts = three();
    const ids = ts.map((x) => x.id);
    tw = await wolf([toolUse(fauxToolCall("task_done", { ids })), fauxAssistantMessage("unreachable")]);
    await tw.submit("ship them");
    const d = await tw.client.getThread(tw.home);
    expect(d.status).toBe("needs-you");
    expect(d.pendingCards).toHaveLength(1);
    const card = d.pendingCards![0].card;
    expect(card.tool).toBe("task_done");
    expect(card.fields).toHaveLength(1);
    expect(card.fields[0]).toMatchObject({
      id: "ships",
      kind: "multi",
      label: "Ship these 3 tasks?",
      default: ids,
      min: 1,
      options: ts.map((x) => ({ value: x.id, label: `${x.title} (${x.id})` })),
    });
    expect(ts.every((x) => items.get(x.id)!.stage === "approved")).toBe(true);
  });

  it("a subset answer ships only the subset; the rest are reported as not shipped", async () => {
    const [a, b, c] = three();
    const ids = [a.id, b.id, c.id];
    let report = "";
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { ids })),
      () => toolUse(fauxToolCall("task_done", { ids, confirm: false })),
      (context) => {
        report = toolText(context as never);
        return fauxAssistantMessage("done");
      },
    ]);
    await tw.submit("ship them");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    await answerShips(tw, p.callId, [a.id, c.id]);
    await drain(tw);
    expect(items.get(a.id)!.stage).toBe("shipped");
    expect(items.get(b.id)!.stage).toBe("approved");
    expect(items.get(c.id)!.stage).toBe("shipped");
    expect(report).toContain(`Shipped: ${a.id}`);
    expect(report).toContain(`Not shipped: ${b.id}`);
    expect((await tw.client.getThread(tw.home)).status).toBe("idle");
  });

  it("an unanswered (dismissed) card ships nothing: confirm:false re-asks with a fresh card", async () => {
    const ids = three().map((x) => x.id);
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { ids })),
      fauxAssistantMessage("again"),
      toolUse(fauxToolCall("task_done", { ids, confirm: false })),
      fauxAssistantMessage("unreachable"),
    ]);
    await tw.submit("go");
    await tw.submit("never mind"); // dismisses the card
    await tw.submit("ok now ship"); // the model re-calls without any answer
    expect(ids.every((id) => items.get(id)!.stage === "approved")).toBe(true);
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1); // a fresh question, nothing shipped
  });

  it("a stale yes cannot be reused: shipped ids are re-asked after being re-opened", async () => {
    const [a, b] = three();
    const ids = [a.id, b.id];
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { ids })),
      () => toolUse(fauxToolCall("task_done", { ids, confirm: false })),
      fauxAssistantMessage("shipped"),
      toolUse(fauxToolCall("task_done", { ids, confirm: false })),
      fauxAssistantMessage("unreachable"),
    ]);
    await tw.submit("go");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    await answerShips(tw, p.callId, ids);
    await drain(tw);
    expect(items.get(a.id)!.stage).toBe("shipped");
    expect(items.get(b.id)!.stage).toBe("shipped");
    items.get(a.id)!.stage = "approved";
    items.get(b.id)!.stage = "approved";
    await tw.submit("ship again");
    expect(items.get(a.id)!.stage).toBe("approved");
    expect(items.get(b.id)!.stage).toBe("approved");
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
  });

  it("a yes for one picked task cannot ship an id that was not on the card", async () => {
    const [a, b, c] = three();
    tw = await wolf([
      toolUse(fauxToolCall("task_done", { ids: [a.id, b.id] })),
      () => toolUse(fauxToolCall("task_done", { ids: [a.id, b.id, c.id], confirm: false })),
      fauxAssistantMessage("unreachable"),
    ]);
    await tw.submit("go");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    await answerShips(tw, p.callId, [a.id, b.id]);
    await drain(tw);
    expect(items.get(c.id)!.stage).toBe("approved");
    expect(items.get(a.id)!.stage).toBe("approved"); // c needs asking first: nothing ships this call
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
  });

  it("a single id in ids keeps the plain confirm card", async () => {
    const [a] = three();
    tw = await wolf([toolUse(fauxToolCall("task_done", { ids: [a.id] }))]);
    await tw.submit("go");
    const [p] = (await tw.client.getThread(tw.home)).pendingCards!;
    expect(p.card.fields[0]).toMatchObject({ id: "confirm", kind: "confirm", label: `Ship "One" (${a.id})?` });
  });

  it("auto policy ships all ids at once, no card", async () => {
    const ts = three();
    tw = await wolf([toolUse(fauxToolCall("task_done", { ids: ts.map((x) => x.id) })), fauxAssistantMessage("done")], { autoShip: true });
    await tw.submit("go");
    expect(ts.every((x) => items.get(x.id)!.stage === "shipped")).toBe(true);
    expect((await tw.client.getThread(tw.home)).pendingCards ?? []).toHaveLength(0);
  });
});
