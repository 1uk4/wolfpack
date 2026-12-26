import { createServer, type Server } from "node:http";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadSummary } from "@wolfpack/protocol";
import { makeTempRepo, type TempRepo } from "@wolfpack/workspaces";
import type { ToolContext } from "@wolfpack/engine/extension";
import { fauxAssistantMessage, fauxToolCall } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";
import { createHandoffRows } from "../cards/handoff-rows.js";
import type { Card } from "@wolfpack/protocol";
import { ThreadBridge, createThreadTools, type ThreadHost } from "./thread-tools.js";

const ID = "work-wolfpack-abc1234";
const LABEL = `Hand off ${ID} Plan it to its thread?`;

type Lookup = { status: string; answers?: Record<string, unknown>; laterResults: Array<{ message: { content: string } }> } | undefined;
const yes: Lookup = { status: "answered", answers: { confirm: { value: true } }, laterResults: [] };

function setup(
  opts: {
    kind?: string;
    card?: Lookup;
    cardLabel?: string;
    itemKind?: string | null;
    preview?: { baseRef?: string; autoship: boolean };
    domain?: string;
    item?: Awaited<ReturnType<ThreadHost["item"]>>;
    openError?: string;
    cardOpen?: boolean;
  } = {},
) {
  const opened: Array<{ id: string; prompt: string; opener: string }> = [];
  const threads: (ThreadSummary & { baseRef?: string })[] = [];
  const host: ThreadHost = {
    threadOf: () => ({ id: "w/home", kind: opts.kind ?? "home" }),
    item: async () =>
      opts.item ?? { ok: true, title: "Plan it", ...(opts.itemKind === null ? {} : { kind: opts.itemKind ?? "feature" }), domain: opts.domain ?? "wolfpack" },
    handoffPreview: async () => opts.preview ?? { autoship: false },
    open: async (id, prompt, opener) => {
      if (opts.openError) throw new Error(opts.openError);
      opened.push({ id, prompt, opener });
      return {
        id: "w/feat-1",
        wolf: "w",
        kind: "feature",
        title: "Plan it",
        created: true,
        handoff: { accepted: true },
        workspace: { branch: "feat/abc" },
      } as never;
    },
    handoffCardOpen: () => opts.cardOpen ?? false,
    featureThreads: () => threads,
    message: async () => "started",
    reportHome: async () => ({ to: "w/home", noted: true }),
  };
  const bridge = new ThreadBridge();
  bridge.host = host;
  const raised: Card[] = [];
  bridge.handoffs = createHandoffRows({
    den: undefined,
    homeId: "w/home",
    home: () => ({
      raiseClassifierCard: (_id, card) => void raised.push(card),
      closeClassifierCard: () => {},
      hasUserMessage: () => false,
      submit: async () => {},
    }),
    opener: () => host,
    opened: () => {},
    onError: () => {},
  });
  const tools = createThreadTools(bridge, { domains: ["wolfpack"] });
  const run = (name: string, args: object) => {
    const label = opts.cardLabel ?? LABEL;
    const ctx = {
      conversationId: 7,
      conversation: { latestCard: async (_t: string, m: (c: never) => boolean) => (opts.card && m({ fields: [{ label }] } as never) ? opts.card : undefined) },
    } as unknown as ToolContext;
    return tools.find((t) => t.name === name)!.execute(args as never, ctx);
  };
  return { run, opened, threads, raised };
}
const textOf = (r: { content: Array<{ text?: string }> }) => r.content[0].text ?? "";

describe("thread_open", () => {
  it("refuses outside the home thread and opens nothing", async () => {
    const s = setup({ kind: "feature" });
    const r = await s.run("thread_open", { workId: ID });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("home thread only");
    expect(s.opened).toEqual([]);
  });

  it("raises the Hand off / Cancel card and opens nothing before the owner answers", async () => {
    const s = setup();
    const r = await s.run("thread_open", { workId: ID });
    expect(r.endTurn).toBe(true);
    expect(s.raised[0]?.fields[0]).toMatchObject({ kind: "confirm", label: LABEL, confirmLabel: "Hand off", rejectLabel: "Cancel" });
    expect(s.opened).toEqual([]);
  });

  it("the card and the pointer state the resolved base branch and auto-ship setting", async () => {
    const on = setup({ preview: { baseRef: "rel", autoship: true } });
    const description = (await on.run("thread_open", { workId: ID }), on.raised[0]!.fields[0].description as string);
    expect(description).toContain("Branch from origin/rel");
    expect(description).toContain("Auto-ship tasks: ON (from the feature body)");
    const off = setup();
    const offDescription = (await off.run("thread_open", { workId: ID }), off.raised[0]!.fields[0].description as string);
    expect(offDescription).toContain("Branch from the home branch");
    expect(offDescription).toContain("Auto-ship tasks: off (card per task)");
    const yesOn = setup({ card: yes, preview: { baseRef: "rel", autoship: true } });
    await yesOn.run("thread_open", { workId: ID });
    expect(yesOn.opened[0].prompt).toContain("Branch from origin/rel. Auto-ship tasks: ON (from the feature body).");
  });

  it("after an explicit Cancel, a later call raises a fresh card (the owner asking again is the trigger)", async () => {
    const s = setup({ card: { status: "answered", answers: { confirm: { value: false } }, laterResults: [] } });
    const r = await s.run("thread_open", { workId: ID });
    expect(s.raised[0]?.fields[0]).toMatchObject({ label: LABEL });
    expect(s.opened).toEqual([]);
  });

  it("a superseded or unanswered card is not a no: the next call asks again", async () => {
    const s = setup({ card: { status: "unanswered", laterResults: [] } });
    const r = await s.run("thread_open", { workId: ID });
    expect(s.raised[0]?.fields[0]).toMatchObject({ label: LABEL });
    expect(s.opened).toEqual([]);
  });

  it("after a yes, opens the thread with the short pointer and this home as opener", async () => {
    const s = setup({ card: yes });
    const r = await s.run("thread_open", { workId: ID });
    expect(s.opened).toEqual([
      {
        id: ID,
        opener: "w/home",
        prompt: `You've been handed off ${ID} from home. Read the plan with task_query {id: "${ID}"} and start working; keep the tasks, notes, stages and the Record current. Branch from the home branch. Auto-ship tasks: off (card per task).`,
      },
    ]);
    expect(textOf(r)).toBe(`Handed off ${ID}: thread w/feat-1, branch feat/abc, created, pointer accepted. It works on its own; do not poll.`);
  });

  it("a card still open ends the turn without a second card, even when the transcript reads it as dismissed", async () => {
    const s = setup({ cardOpen: true, card: { status: "dismissed", laterResults: [] } });
    const r = await s.run("thread_open", { workId: ID });
    expect(r.endTurn).toBe(true);
    expect(s.raised).toEqual([]);
    expect(s.opened).toEqual([]);
  });

  it("a yes that was already acted on does not open again: it asks anew", async () => {
    const s = setup({ card: { ...yes, laterResults: [{ message: { content: `Handed off ${ID}: thread w/feat-1` } }] } });
    const r = await s.run("thread_open", { workId: ID });
    expect(s.raised[0]?.fields[0]).toMatchObject({ label: LABEL });
    expect(s.opened).toEqual([]);
  });

  it("a yes for another work id does not authorise this one", async () => {
    // The card lookup matches on the label, which carries the id: only the other id's card is answered.
    const s = setup({ card: yes, cardLabel: "Hand off work-wolfpack-other99 Plan it to its thread?" });
    const r = await s.run("thread_open", { workId: ID });
    expect(s.raised[0]?.fields[0]).toMatchObject({ label: LABEL });
    expect(s.opened).toEqual([]);
  });

  it("refuses a work item that is not a feature, or whose kind is unknown (Work API unconfigured)", async () => {
    for (const itemKind of ["task", null]) {
      const s = setup({ itemKind });
      const r = await s.run("thread_open", { workId: ID });
      expect(r.isError).toBe(true);
      expect(s.raised).toEqual([]);
    }
  });

  it("refuses a feature outside the wolf's domains", async () => {
    const s = setup({ domain: "personal" });
    const r = await s.run("thread_open", { workId: ID });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("not one of this wolf's domains");
    expect(s.raised).toEqual([]);
  });

  it("refuses a malformed or missing work item", async () => {
    for (const message of ["malformed work item id", "no such work item"]) {
      const s = setup({ item: { ok: false, message } });
      const r = await s.run("thread_open", { workId: ID });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain(message);
      expect(s.raised).toEqual([]);
    }
  });

  it("when opening fails it returns a refusal and leaves the yes usable for a retry", async () => {
    const s = setup({ card: yes, openError: "could not prepare the feature worktree" });
    const r = await s.run("thread_open", { workId: ID });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("Not handed off: could not prepare the feature worktree");
    expect(s.raised).toEqual([]);
  });
});

describe("threads_list", () => {
  it("shows each feature thread's state and marks the ones this home handed off", async () => {
    const s = setup();
    const mk = (n: string, extra: Partial<ThreadSummary> & { baseRef?: string }) =>
      ({
        id: `w/${n}`,
        wolf: "w",
        kind: "feature",
        title: `T-${n}`,
        boundWorkItem: `work-wolfpack-${n}`,
        workspace: { branch: `feat/${n}` },
        ...extra,
      }) as ThreadSummary;
    s.threads.push(
      mk("a", { status: "busy", openerThreadId: "w/home" }),
      mk("b", { status: "needs-you", baseRef: "origin/rel", settings: { tier: "main", autonomy: "auto-ship" } }),
      mk("c", { status: "idle", openerThreadId: "w/other" }),
      mk("d", { status: "idle", closed: true }),
    );
    expect(textOf(await s.run("threads_list", {}))).toBe(
      [
        "- work-wolfpack-a T-a [working] branch feat/a, handed off by this home",
        "- work-wolfpack-b T-b [waiting on you] branch feat/b base origin/rel autoship tasks, no opener",
        "- work-wolfpack-c T-c [idle] branch feat/c, opened from w/other",
        "- work-wolfpack-d T-d [done] branch feat/d, no opener",
      ].join("\n"),
    );
  });

  it("refuses outside the home thread", async () => {
    const r = await setup({ kind: "feature" }).run("threads_list", {});
    expect(r.isError).toBe(true);
  });
});

describe("thread_open on a real wolf", () => {
  let tw: TestWolf | undefined;
  let repo: TempRepo | undefined;
  let work: Server | undefined;
  afterEach(async () => {
    await tw?.stop();
    tw = undefined;
    repo?.cleanup();
    repo = undefined;
    await new Promise<void>((r) => (work ? work.close(() => r()) : r()));
    work = undefined;
  });
  const toolUse = (...calls: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
  const drain = async (w: TestWolf, id: string) => {
    for await (const _ of w.client.watchTurn(id));
  };

  const answer = (w: TestWolf, callId: string, value: boolean) =>
    w.client.v1.threads.answerCard({ path: { id: w.home, callId }, body: { answers: { confirm: { value } } } });
  const features = async (w: TestWolf) => (await w.client.listThreads("testwolf")).filter((t) => t.kind === "feature");

  it("raises the card from home; after a yes the real createThread opens the thread with the pointer and home as opener", async () => {
    const FEATURE = "work-wolfpack-feat0001";
    work = createServer((req, res) => {
      const id = decodeURIComponent((req.url ?? "").split("?")[0]!.split("/").pop() ?? "");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ item: { id, kind: "feature", stage: "build", domain: "wolfpack", title: "Plan it" }, body: "" }));
    });
    await new Promise<void>((r) => work!.listen(0, "127.0.0.1", r));
    repo = makeTempRepo("demo");
    tw = await startTestWolf({
      script: [
        toolUse(fauxToolCall("thread_open", { workId: FEATURE })),
        toolUse(fauxToolCall("thread_open", { workId: FEATURE })),
        fauxAssistantMessage("ok"),
        fauxAssistantMessage("ok"),
      ],
      workspace: repo.dir,
      yaml: `worktree:\n  root: ${repo.root}\n`,
      env: { WORK_ENDPOINT: `http://127.0.0.1:${(work.address() as AddressInfo).port}`, WORK_TOKEN: "t" },
    });
    await tw.submit("hand it off");
    const card = (await tw.client.getThread(tw.home)).pendingCards![0];
    expect(card.card.fields[0]).toMatchObject({ label: `Hand off ${FEATURE} Plan it to its thread?`, confirmLabel: "Hand off", rejectLabel: "Cancel" });
    expect((await tw.client.listThreads("testwolf")).filter((t) => t.kind === "feature")).toEqual([]); // nothing opened before the yes
    await answer(tw, card.callId, true);
    await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).pendingCards ?? []).toEqual([]), { timeout: 20_000 });
    await drain(tw, tw.home);
    const [feature] = await features(tw);
    expect(feature).toMatchObject({ boundWorkItem: FEATURE, openerThreadId: tw.home });
    // The extension reads the per-conversation file, so a new feature thread has it with hands-off before any restart.
    const convs = join(tw.wolf.config.den, "factory", "conversations");
    const files = readdirSync(convs)
      .map((c) => join(convs, c, "thread-settings.json"))
      .filter((f) => existsSync(f));
    expect(files.map((f) => JSON.parse(readFileSync(f, "utf-8")))).toContainEqual({ autonomy: "hands-off", autoShip: true });
    await drain(tw, feature.id);
    const first = (await tw.client.getThread(feature.id)).messages.find((m) => m.role === "user");
    expect(first?.text).toBe(
      `You've been handed off ${FEATURE} from home. Read the plan with task_query {id: "${FEATURE}"} and start working; keep the tasks, notes, stages and the Record current. Branch from the home branch. Auto-ship tasks: off (card per task).`,
    );
  });

  it("answers a yes at once over HTTP, shows it as opening, refuses a second answer, then tells home once", async () => {
    const FEATURE = "work-wolfpack-feat0001";
    let gate: Promise<void> | undefined;
    let release!: () => void;
    work = createServer((req, res) => {
      const id = decodeURIComponent((req.url ?? "").split("?")[0]!.split("/").pop() ?? "");
      res.setHeader("content-type", "application/json");
      void (gate ?? Promise.resolve()).then(() =>
        res.end(JSON.stringify({ item: { id, kind: "feature", stage: "build", domain: "wolfpack", title: "Plan it" }, body: "" })),
      );
    });
    await new Promise<void>((r) => work!.listen(0, "127.0.0.1", r));
    repo = makeTempRepo("demo");
    tw = await startTestWolf({
      script: [toolUse(fauxToolCall("thread_open", { workId: FEATURE })), ...Array.from({ length: 4 }, () => fauxAssistantMessage("ok"))],
      workspace: repo.dir,
      yaml: `worktree:\n  root: ${repo.root}\n`,
      env: { WORK_ENDPOINT: `http://127.0.0.1:${(work.address() as AddressInfo).port}`, WORK_TOKEN: "t" },
    });
    await tw.submit("hand it off");
    const [card] = (await tw.client.getThread(tw.home)).pendingCards!;
    expect(card!.card.meta).toMatchObject({ row: "handoff", workId: FEATURE, title: "Plan it" });
    gate = new Promise<void>((r) => (release = r));
    const announced: unknown[] = [];
    const home = (tw.wolf.server as unknown as { registry: { home: { observe(fn: (ev: { type: string; card?: { card: Card } }) => void): void } } }).registry
      .home;
    home.observe((ev) => ev.type === "card-pending" && announced.push(ev.card!.card.meta?.state));
    await answer(tw, card!.callId, true);
    expect(announced).toEqual(["opening"]);
    expect((await tw.client.getThread(tw.home)).pendingCards![0]!.card.meta).toMatchObject({ state: "opening" });
    await expect(answer(tw, card!.callId, false)).rejects.toMatchObject({ status: 409 });
    release();
    await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).pendingCards ?? []).toEqual([]), { timeout: 20_000 });
    const told = async () => (await tw!.client.getThread(tw!.home)).messages.filter((m) => m.role === "user" && m.text.includes(`Handed off ${FEATURE}`));
    await vi.waitFor(async () => expect(await told()).toHaveLength(1), { timeout: 10_000 });
    expect((await told())[0]!.text).toContain(`[handoff-row id=${card!.callId} work=${FEATURE} outcome=opened]`);
    expect(await features(tw)).toHaveLength(1);
  }, 40_000);

  // work-wolfpack-Kh7qygD: the owner's message makes the transcript lookup read the still open card as dismissed.
  it("does not ask a second time when the owner wrote something before answering", async () => {
    const FEATURE = "work-wolfpack-feat0001";
    work = createServer((req, res) => {
      const id = decodeURIComponent((req.url ?? "").split("?")[0]!.split("/").pop() ?? "");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ item: { id, kind: "feature", stage: "build", domain: "wolfpack", title: "Plan it" }, body: "" }));
    });
    await new Promise<void>((r) => work!.listen(0, "127.0.0.1", r));
    repo = makeTempRepo("demo");
    tw = await startTestWolf({
      script: [
        toolUse(fauxToolCall("thread_open", { workId: FEATURE })),
        fauxAssistantMessage("asked"),
        toolUse(fauxToolCall("thread_open", { workId: FEATURE })),
        fauxAssistantMessage("still waiting"),
      ],
      workspace: repo.dir,
      yaml: `worktree:\n  root: ${repo.root}\n`,
      env: { WORK_ENDPOINT: `http://127.0.0.1:${(work.address() as AddressInfo).port}`, WORK_TOKEN: "t" },
    });
    await tw.submit("hand it off");
    await tw.submit("one more thing");
    await tw.submit("hand it off again");
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
  });
});
