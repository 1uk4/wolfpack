import { createServer, type Server } from "node:http";
import { readdirSync, readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadSummary } from "@wolfpack/protocol";
import { makeTempRepo, type TempRepo } from "@wolfpack/workspaces";
import { Type, type ToolContext } from "@wolfpack/engine/extension";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { confirmCard, pagedCard } from "@wolfpack/engine/turn/cards.js";
import type { ExtensionRuntime } from "../run.js";
import { answerPaged, plainCall, plainCardExtension } from "../testing/test-ask-call.js";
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
    preview?: Awaited<ReturnType<ThreadHost["handoffPreview"]>>;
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
    handoffPreview: async () => opts.preview ?? { autoship: false, autonomy: "hands-off" },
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
    handoffState: () => "none",
    handoffThread: async () => undefined,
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
    refusal: () => undefined,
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
    const on = setup({ preview: { baseRef: "rel", autoship: true, autonomy: "hands-off" } });
    const description = (await on.run("thread_open", { workId: ID }), on.raised[0]!.fields[0].description as string);
    expect(description).toContain("Branch from origin/rel");
    expect(description).toContain("Tasks ship without a card; the thread merges its own pull request on green CI");
    const off = setup({ preview: { autoship: false, autonomy: "ask" } });
    const offDescription = (await off.run("thread_open", { workId: ID }), off.raised[0]!.fields[0].description as string);
    expect(offDescription).toContain("Branch from the home branch");
    expect(offDescription).toContain("Each task ships only after the owner's yes on a card; the owner merges the pull request");
    const yesOn = setup({ card: yes, preview: { baseRef: "rel", autoship: true, autonomy: "hands-off" } });
    await yesOn.run("thread_open", { workId: ID });
    expect(yesOn.opened[0].prompt).toContain("Branch from origin/rel. Tasks ship without a card; the thread merges its own pull request on green CI.");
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
        prompt: `You've been handed off ${ID} from home. Read the plan with task_query {id: "${ID}"} and start working; keep the tasks, notes, stages and the Record current. Branch from the home branch. Tasks ship without a card; the thread merges its own pull request on green CI.`,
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
      `You've been handed off ${FEATURE} from home. Read the plan with task_query {id: "${FEATURE}"} and start working; keep the tasks, notes, stages and the Record current. Branch from the home branch. Tasks ship without a card; the thread merges its own pull request on green CI.`,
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

  const FEAT = "work-wolfpack-feat0001";
  /** A Work API with one feature in build, a repo, and the options to boot a real wolf on them. */
  const rigReal = async () => {
    work = createServer((req, res) => {
      const id = decodeURIComponent((req.url ?? "").split("?")[0]!.split("/").pop() ?? "");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ item: { id, kind: "feature", stage: "build", domain: "wolfpack", title: "Plan it" }, body: "" }));
    });
    await new Promise<void>((r) => work!.listen(0, "127.0.0.1", r));
    repo = makeTempRepo("demo");
    return {
      workspace: repo.dir,
      yaml: `worktree:\n  root: ${repo.root}\n`,
      env: { WORK_ENDPOINT: `http://127.0.0.1:${(work.address() as AddressInfo).port}`, WORK_TOKEN: "t" },
    };
  };
  const oks = (n: number) => Array.from({ length: n }, () => fauxAssistantMessage("ok"));
  const userTexts = async (w: TestWolf) => (await w.client.getThread(w.home)).messages.filter((m) => m.role === "user").map((m) => m.text);
  const noCards = (w: TestWolf) => vi.waitFor(async () => expect((await w.client.getThread(w.home)).pendingCards ?? []).toEqual([]), { timeout: 20_000 });

  it("is not held by a sibling card: a yes on the row opens while another card waits", async () => {
    const boot = await rigReal();
    tw = await startTestWolf({
      ...boot,
      script: [toolUse(fauxToolCall("thread_open", { workId: FEAT })), toolUse(plainCall({ question: "Unrelated?", kind: "confirm" })), ...oks(4)],
      hooks: { extensions: (rt) => [plainCardExtension(rt)] },
    });
    await tw.submit("hand it off");
    await tw.submit("and something else");
    const cards = (await tw.client.getThread(tw.home)).pendingCards!;
    expect(cards.map((c) => c.card.tool).sort()).toEqual(["plain_card", "thread_open"]);
    await answer(tw, cards.find((c) => c.card.tool === "thread_open")!.callId, true);
    await vi.waitFor(async () => expect(await features(tw!)).toHaveLength(1), { timeout: 20_000 });
    await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).pendingCards!.map((c) => c.card.tool)).toEqual(["plain_card"]));
    // The notice is an ordinary message: it waits behind the other card and arrives once that one is answered.
    await answer(tw, cards.find((c) => c.card.tool === "plain_card")!.callId, true);
    await vi.waitFor(async () => expect((await userTexts(tw!)).join()).toContain(`Handed off ${FEAT}`), { timeout: 10_000 });
  }, 40_000);

  it("finds after a restart that the thread had taken the pointer, though the row still said opening", async () => {
    const boot = await rigReal();
    const root = mkdtempSync(join(tmpdir(), "handoff-restart-"));
    try {
      tw = await startTestWolf({ ...boot, root, script: [toolUse(fauxToolCall("thread_open", { workId: FEAT })), ...oks(4)] });
      await tw.submit("hand it off");
      const file = join(tw.wolf.config.den, "handoff-rows.json");
      const { rows } = JSON.parse(readFileSync(file, "utf8")) as { rows: object[] };
      await answer(tw, (await tw.client.getThread(tw.home)).pendingCards![0]!.callId, true);
      await noCards(tw);
      await vi.waitFor(() => expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ rows: [] }), { timeout: 10_000 });
      await drain(tw, (await features(tw))[0]!.id);
      await drain(tw, tw.home);
      await tw.stop();
      // As the file was had wolfd died before recording the outcome.
      // (Under another call id: home has not had the notice for this one.)
      writeFileSync(file, JSON.stringify({ rows: rows.map((r) => ({ ...r, callId: "handoff-unrecorded", opening: true })) }));
      tw = await startTestWolf({ ...boot, root, script: oks(4) });
      await noCards(tw);
      await vi.waitFor(async () => expect((await userTexts(tw!)).join()).toContain("its thread has the pointer"), { timeout: 10_000 });
    } finally {
      await tw?.stop();
      tw = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  }, 40_000);

  it("opens the thread after a yes on a card raised before the upgrade, telling the agent to call thread_open once more", async () => {
    const boot = await rigReal();
    // thread_open as it was before hand-off rows: a paged confirm, raised by the tool itself.
    const oldTool = (rt: ExtensionRuntime) =>
      adaptToDurable(
        {
          name: "old-threads",
          tools: [
            {
              name: "thread_open",
              description: "the old tool",
              raisesCard: true,
              parameters: Type.Object({}, { additionalProperties: true }),
              async execute() {
                const card = confirmCard({ tool: "thread_open", title: "Hand off", question: `Hand off ${FEAT} Plan it to its thread?` });
                return { content: [{ type: "text" as const, text: "asked" }], card: pagedCard(card) };
              },
            },
          ],
        },
        { wolfDen: rt.den, wolfName: "testwolf", onCardTool: rt.onCardTool },
      );
    const root = mkdtempSync(join(tmpdir(), "handoff-upgrade-"));
    try {
      tw = await startTestWolf({
        ...boot,
        root,
        script: [toolUse(fauxToolCall("thread_open", { workId: FEAT })), ...oks(2)],
        hooks: { extensions: (rt) => [oldTool(rt)] },
      });
      await tw.submit("hand it off");
      const [card] = (await tw.client.getThread(tw.home)).pendingCards!;
      await tw.stop();
      let heard = "";
      tw = await startTestWolf({
        ...boot,
        root,
        script: [
          (context: { messages: unknown[] }) => {
            heard = JSON.stringify(context.messages);
            return toolUse(fauxToolCall("thread_open", { workId: FEAT }));
          },
          ...oks(3),
        ],
      });
      await answerPaged(tw.client, tw.home, card!.callId, { confirm: { value: true } });
      await vi.waitFor(async () => expect(await features(tw!)).toHaveLength(1), { timeout: 20_000 });
      expect(heard).toContain(`call thread_open for ${FEAT} once more now`);
    } finally {
      await tw?.stop();
      tw = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  }, 40_000);

  it("asks again when a yes on a card raised before the upgrade was never used and the owner has spoken since", async () => {
    const boot = await rigReal();
    // thread_open as it was before hand-off rows: a paged confirm, raised by the tool itself.
    const oldTool = (rt: ExtensionRuntime) =>
      adaptToDurable(
        {
          name: "old-threads",
          tools: [
            {
              name: "thread_open",
              description: "the old tool",
              raisesCard: true,
              parameters: Type.Object({}, { additionalProperties: true }),
              async execute() {
                const card = confirmCard({ tool: "thread_open", title: "Hand off", question: `Hand off ${FEAT} Plan it to its thread?` });
                return { content: [{ type: "text" as const, text: "asked" }], card: pagedCard(card) };
              },
            },
          ],
        },
        { wolfDen: rt.den, wolfName: "testwolf", onCardTool: rt.onCardTool },
      );
    const root = mkdtempSync(join(tmpdir(), "handoff-stale-"));
    try {
      tw = await startTestWolf({
        ...boot,
        root,
        script: [toolUse(fauxToolCall("thread_open", { workId: FEAT })), ...oks(2)],
        hooks: { extensions: (rt) => [oldTool(rt)] },
      });
      await tw.submit("hand it off");
      const [card] = (await tw.client.getThread(tw.home)).pendingCards!;
      await tw.stop();
      tw = await startTestWolf({
        ...boot,
        root,
        script: [
          ...oks(1), // the yes is answered, but thread_open is not called
          toolUse(fauxToolCall("thread_open", { workId: FEAT })),
          ...oks(2),
        ],
      });
      await answerPaged(tw.client, tw.home, card!.callId, { confirm: { value: true } });
      await tw.submit("and much later: hand it off");
      await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).pendingCards?.map((p) => p.card.meta?.row)).toEqual(["handoff"]), {
        timeout: 20_000,
      });
      expect(await features(tw)).toHaveLength(0);
    } finally {
      await tw?.stop();
      tw = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  }, 40_000);

  /** A feature thread that already exists, with the owner's autonomy setting on "ask". */
  const existingThread = async (w: TestWolf) => {
    const { id } = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEAT });
    await w.client.v1.threads.update({ path: { id }, body: { autonomy: "ask" } });
    return id;
  };

  it("states a reused thread's own autonomy, not the new-thread default", async () => {
    const boot = await rigReal();
    tw = await startTestWolf({ ...boot, script: [toolUse(fauxToolCall("thread_open", { workId: FEAT })), ...oks(3)] });
    await existingThread(tw);
    await tw.submit("hand it off");
    const [card] = (await tw.client.getThread(tw.home)).pendingCards!;
    expect(card!.card.meta!.text).toContain("Uses its existing thread");
    expect(card!.card.meta!.text).toContain("Each task ships only after the owner's yes on a card; the owner merges the pull request");
  }, 40_000);

  it("counts a pointer held behind the thread's open card as received after a restart", async () => {
    const boot = await rigReal();
    const root = mkdtempSync(join(tmpdir(), "handoff-held-"));
    try {
      tw = await startTestWolf({
        ...boot,
        root,
        script: [toolUse(plainCall({ question: "Busy?", kind: "confirm" })), toolUse(fauxToolCall("thread_open", { workId: FEAT })), ...oks(4)],
        hooks: { extensions: (rt) => [plainCardExtension(rt)] },
      });
      const feature = await existingThread(tw);
      await tw.client.v1.threads.submit({ path: { id: feature }, body: { input: "ask me", whenBusy: "followUp" } });
      await vi.waitFor(async () => expect((await tw!.client.getThread(feature)).pendingCards).toHaveLength(1), { timeout: 10_000 });
      await tw.submit("hand it off");
      const file = join(tw.wolf.config.den, "handoff-rows.json");
      const { rows } = JSON.parse(readFileSync(file, "utf8")) as { rows: object[] };
      await answer(tw, (await tw.client.getThread(tw.home)).pendingCards![0]!.callId, true);
      await noCards(tw);
      await drain(tw, tw.home);
      await tw.stop();
      writeFileSync(file, JSON.stringify({ rows: rows.map((r) => ({ ...r, callId: "handoff-unrecorded", opening: true })) }));
      tw = await startTestWolf({ ...boot, root, script: oks(4), hooks: { extensions: (rt) => [plainCardExtension(rt)] } });
      await noCards(tw);
      await vi.waitFor(async () => expect((await userTexts(tw!)).join()).toContain("has the pointer"), { timeout: 10_000 });
    } finally {
      await tw?.stop();
      tw = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  }, 40_000);
});
