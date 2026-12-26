/** Handoff: createThread with a first prompt opens (or reuses) a feature thread, records its opener, and gives it its own worktree. */
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTempRepo, type TempRepo } from "@wolfpack/workspaces";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "./testing/scripted-model.js";
import { join } from "node:path";
import { loadThreads } from "./threads/threads.js";
import { startTestWolf, type TestWolf } from "./testing/test-wolf.js";

let tw: TestWolf | undefined;
let repo: TempRepo | undefined;
const rootsToRemove: string[] = [];
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  repo?.cleanup();
  repo = undefined;
  for (const r of rootsToRemove.splice(0)) rmSync(r, { recursive: true, force: true });
});

const FEATURE = "work-wolfpack-feat0001";
const BRANCH = "feat/eat0001-work-wolfpack-feat0001";
const toolUse = (...calls: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
const drain = async (w: TestWolf, id: string) => {
  for await (const _ of w.client.watchTurn(id));
};
const yamlFor = (r: TempRepo) => `worktree:\n  root: ${r.root}\n`;
const boot = async (script: FauxResponseStep[], beforeOpenerSave?: () => void) => {
  repo = makeTempRepo("demo");
  tw = await startTestWolf({ script, workspace: repo.dir, yaml: yamlFor(repo), ...(beforeOpenerSave ? { hooks: { beforeOpenerSave } } : {}) });
  return tw;
};
const userTexts = async (w: TestWolf, id: string) => (await w.client.getThread(id)).messages.filter((m) => m.role === "user").map((m) => m.text);
const featBranches = () =>
  repo!
    .git(["branch", "--format=%(refname:short)"])
    .split("\n")
    .filter((x) => x.startsWith("feat/"));

describe("handoff to a feature thread", () => {
  it("opens the thread with the brief as its first turn, records the opener and the worktree, and says the brief was taken", async () => {
    const w = await boot([fauxAssistantMessage("GOT_BRIEF")]);
    const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "build it", openerThreadId: w.home });
    expect(t).toMatchObject({ kind: "feature", boundWorkItem: FEATURE, openerThreadId: w.home, handoff: { accepted: true } });
    expect(t.workspace?.branch).toBe(BRANCH);
    await drain(w, t.id);
    expect((await w.client.getThread(t.id)).messages.map((m) => m.text)).toEqual(["build it", "GOT_BRIEF"]);
  });

  it("a second handoff reuses the thread and the worktree, and keeps the first opener", async () => {
    const w = await boot([fauxAssistantMessage("ONE"), fauxAssistantMessage("TWO")]);
    const a = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "first", openerThreadId: w.home });
    await drain(w, a.id);
    const b = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "second", openerThreadId: "other" });
    await drain(w, b.id);
    expect(b.id).toBe(a.id);
    expect(b.openerThreadId).toBe(w.home);
    expect(b.workspace?.path).toBe(a.workspace?.path);
    expect((await w.client.getThread(a.id)).messages.map((m) => m.text)).toEqual(["first", "ONE", "second", "TWO"]);
    expect(featBranches()).toEqual([BRANCH]);
  });

  it("steers the brief into a running turn instead of queueing or refusing it", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const w = await boot([async () => (await gate, fauxAssistantMessage("DONE"))]);
    const a = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "start", openerThreadId: w.home });
    await vi.waitFor(() => expect(w.scripted.faux.state.callCount).toBe(1)); // mid-turn
    expect((await w.client.getThread(a.id)).busy).toBe(true);
    await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "also this" });
    open();
    await drain(w, a.id);
    const t = await w.client.getThread(a.id);
    expect(t.messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual(["start", "also this"]);
    expect(t.messages.filter((m) => m.role === "assistant")).toHaveLength(1); // one turn: the second brief was steered in, not queued as another
  });

  it("an existing thread with history moves into its worktree and its brief says so", async () => {
    const w = await boot([fauxAssistantMessage("HI"), fauxAssistantMessage("ON_IT")]);
    const plain = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE });
    expect(plain.workspace?.path).toBe(repo!.dir); // before the handoff it works in the wolf's checkout
    await w.client.submit(plain.id, "hello", { whenBusy: "reject" });
    await drain(w, plain.id);
    const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "do the work", openerThreadId: w.home });
    await drain(w, t.id);
    expect(t.workspace?.branch).toBe(BRANCH);
    expect(t.workspace?.path).not.toBe(repo!.dir);
    const [, brief] = await userTexts(w, t.id);
    expect(brief).toContain(`This thread now works in ${t.workspace?.path}`);
    expect(brief).toContain("use paths there");
    expect(brief.endsWith("do the work")).toBe(true);
  });

  it("`autoship: tasks` in the feature's document turns that thread's auto-ship on at handoff; no line leaves it off", async () => {
    let body = "# Plan\nautoship: tasks\n";
    const work = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ item: { id: FEATURE, title: "F", kind: "feature", stage: "plan", dependsOn: [], domain: "wolfpack" }, body }));
    });
    await new Promise<void>((r) => work.listen(0, "127.0.0.1", r));
    try {
      repo = makeTempRepo("demo");
      const endpoint = `http://127.0.0.1:${(work.address() as AddressInfo).port}`;
      const w = (tw = await startTestWolf({
        script: [fauxAssistantMessage("ON"), fauxAssistantMessage("ON2")],
        workspace: repo.dir,
        yaml: yamlFor(repo),
        env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" },
      }));
      const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home });
      await drain(w, t.id);
      expect((await w.client.v1.threads.settings({ path: { id: t.id } })).autonomy).toBe("hands-off"); // new feature threads default to hands-off; the directive never lowers it
      body = "# Plan\nno directive here";
      const other = "work-wolfpack-feat0002";
      const u = await w.client.createThread!("testwolf", { kind: "feature", workItemId: other, firstPrompt: "go", openerThreadId: w.home });
      await drain(w, u.id);
      expect((await w.client.v1.threads.settings({ path: { id: u.id } })).autonomy).toBe("hands-off");
    } finally {
      await new Promise((r) => work.close(r));
    }
  });

  describe("branch-base", () => {
    const INIT = "work-wolfpack-init0001";
    let failing = false;
    const serve = async () => {
      const bodies: Record<string, { item: Record<string, unknown>; body: string }> = {
        [FEATURE]: {
          item: { id: FEATURE, title: "F", kind: "feature", stage: "plan", dependsOn: [], domain: "wolfpack", partOf: INIT },
          body: "# Plan\nno directive",
        },
        [INIT]: { item: { id: INIT, title: "I", kind: "initiative", stage: "plan", dependsOn: [], domain: "wolfpack" }, body: "branch-base: rel" },
      };
      const work = createServer((req, res) => {
        const id = decodeURIComponent((req.url ?? "").replace(/^\/v1\/work\//, ""));
        if (failing) return void res.writeHead(500).end("boom");
        const found = bodies[id];
        if (!found)
          return void res
            .writeHead(404, { "content-type": "application/json" })
            .end(JSON.stringify({ error: { code: "not_found", message: "no", requestId: "r1" } }));
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(found));
      });
      await new Promise<void>((r) => work.listen(0, "127.0.0.1", r));
      return work;
    };
    const bootWithOrigin = async (work: ReturnType<typeof createServer>) => {
      repo = makeTempRepo("demo");
      const origin = `${repo.base}/origin.git`;
      repo.git(["clone", "-q", "--bare", repo.dir, origin]);
      repo.git(["remote", "add", "origin", origin]);
      const home = repo.git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
      repo.git(["checkout", "-q", "-b", "rel"]);
      const ahead = repo.commitFile("rel.txt", "r", "on rel");
      repo.git(["push", "-q", "origin", "rel"]);
      repo.git(["checkout", "-q", home]);
      repo.git(["branch", "-q", "-D", "rel"]);
      const endpoint = `http://127.0.0.1:${(work.address() as AddressInfo).port}`;
      const w = (tw = await startTestWolf({
        script: [fauxAssistantMessage("ON")],
        workspace: repo.dir,
        yaml: yamlFor(repo),
        env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" },
      }));
      return { w, ahead };
    };

    it("reads the base from the initiative when the feature has none, cuts the worktree from origin/<ref>, and keeps the ref on the saved thread", async () => {
      failing = false;
      const work = await serve();
      try {
        const { w, ahead } = await bootWithOrigin(work);
        const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home });
        await drain(w, t.id);
        expect(repo!.git(["rev-parse", "HEAD"], t.workspace?.path)).toBe(ahead);
        expect(t.handoff?.notice).toBeUndefined();
        expect(loadThreads(join(w.root, "den")).find((s) => s.id === t.id)?.baseRef).toBe("rel");
        expect((await w.client.getThread(t.id)).mergeTarget).toBe("rel"); // the summary the console reads
      } finally {
        await new Promise((r) => work.close(r));
      }
    });

    it("a Work API failure at handoff cuts from the home branch and says so in the handoff result and onError", async () => {
      failing = true;
      const work = await serve();
      try {
        const { w, ahead } = await bootWithOrigin(work);
        const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home });
        await drain(w, t.id);
        expect(t.handoff?.notice).toMatch(/^branch-base not read: .*HTTP 500.*; using home branch$/);
        expect(repo!.git(["rev-parse", "HEAD"], t.workspace?.path)).not.toBe(ahead);
        expect(repo!.git(["rev-parse", "HEAD"], t.workspace?.path)).toBe(repo!.git(["rev-parse", "HEAD"]));
      } finally {
        await new Promise((r) => work.close(r));
      }
    });
  });

  it("the last task shipping from the feature thread gives that thread the end-of-feature turn, with the home branch as PR base", async () => {
    repo = makeTempRepo("demo");
    const stub = defineExtension({
      name: "stub-task-done",
      tools: [
        defineTool({
          name: "task_done",
          description: "d",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            return { output: [{ type: "text" as const, text: `Shipped: work-wolfpack-t1\nFeature-complete: ${FEATURE}` }] };
          },
        }),
      ],
    });
    const w = (tw = await startTestWolf({
      script: [toolUse(fauxToolCall("task_done", {})), fauxAssistantMessage("SHIPPED"), fauxAssistantMessage("CLOSING")],
      workspace: repo.dir,
      yaml: yamlFor(repo),
      hooks: { extensions: [stub] },
    }));
    const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home });
    await vi.waitFor(async () => expect((await userTexts(w, t.id)).length).toBe(2));
    await drain(w, t.id);
    const base = repo.git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
    const [, turn] = await userTexts(w, t.id);
    expect(turn).toContain(`Every task of ${FEATURE} has shipped.`);
    expect(turn).toContain(`gh pr create --base ${base} --head ${BRANCH}`);
    expect(turn).toContain("Never merge");
    expect(turn).toContain("never force-push");
    expect(turn).toContain("report_home with the error");
    // The graduation ask is the last step: after report_home, once, and a cancel leaves the feature open.
    expect(turn.indexOf(`task_graduate(${FEATURE}) once`)).toBeGreaterThan(turn.indexOf("Call report_home with the PR URL"));
    expect(turn).toContain("graduate when the PR is merged");
    expect(turn).toContain("the feature stays open and you keep working here");
  });

  it("a second ship of the same feature does not send a second end-of-feature turn", async () => {
    repo = makeTempRepo("demo");
    const stub = defineExtension({
      name: "stub-task-done",
      tools: [
        defineTool({
          name: "task_done",
          description: "d",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            return { output: [{ type: "text" as const, text: `Shipped: work-wolfpack-t1\nFeature-complete: ${FEATURE}` }] };
          },
        }),
      ],
    });
    const w = (tw = await startTestWolf({
      script: [
        toolUse(fauxToolCall("task_done", {})),
        fauxAssistantMessage("SHIPPED"),
        fauxAssistantMessage("CLOSING"),
        toolUse(fauxToolCall("task_done", {})),
        fauxAssistantMessage("SHIPPED2"),
      ],
      workspace: repo.dir,
      yaml: yamlFor(repo),
      hooks: { extensions: [stub] },
    }));
    const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home });
    await vi.waitFor(async () => expect((await userTexts(w, t.id)).length).toBe(2));
    await drain(w, t.id);
    await w.client.submit(t.id, "ship again", { whenBusy: "reject" });
    await vi.waitFor(async () => expect((await w.client.getThread(t.id)).messages.map((m) => m.text)).toContain("SHIPPED2"));
    await drain(w, t.id);
    await new Promise((r) => setTimeout(r, 300)); // room for a (wrong) second turn to arrive
    const users = await userTexts(w, t.id);
    expect(users).toHaveLength(3);
    expect(users.filter((x) => x.startsWith(`Every task of ${FEATURE} has shipped.`))).toHaveLength(1);
  });

  it("a thread closed before the last ship lands gets no end-of-feature turn", async () => {
    repo = makeTempRepo("demo");
    let threadId = "";
    const stub = defineExtension({
      name: "stub-task-done",
      tools: [
        defineTool({
          name: "task_done",
          description: "d",
          parameters: { type: "object" as const, properties: {}, required: [] },
          async execute() {
            await tw!.client.v1.threads.update({ path: { id: threadId }, body: { closed: true } });
            return { output: [{ type: "text" as const, text: `Shipped: work-wolfpack-t1\nFeature-complete: ${FEATURE}` }] };
          },
        }),
      ],
    });
    const w = (tw = await startTestWolf({
      script: [toolUse(fauxToolCall("task_done", {})), fauxAssistantMessage("SHIPPED"), fauxAssistantMessage("UNEXPECTED")],
      workspace: repo.dir,
      yaml: yamlFor(repo),
      hooks: { extensions: [stub] },
    }));
    const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home });
    threadId = t.id;
    await vi.waitFor(async () => expect((await w.client.getThread(t.id)).messages.map((m) => m.text)).toContain("SHIPPED"));
    await new Promise((r) => setTimeout(r, 300));
    expect(await userTexts(w, t.id)).toEqual(["go"]);
  });

  it("a worktree failure returns the error and leaves no thread or opener behind; a retry works", async () => {
    const w = await boot([fauxAssistantMessage("OK")]);
    repo!.git(["branch", BRANCH]); // someone else's branch where the worktree would go
    await expect(w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: "first-try" })).rejects.toThrow(
      /already exists/,
    );
    expect((await w.client.listThreads("testwolf")).filter((x) => x.kind === "feature")).toEqual([]);
    repo!.git(["branch", "-D", BRANCH]);
    const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home });
    await drain(w, t.id);
    expect(t.openerThreadId).toBe(w.home); // not the failed attempt's opener
    expect(t.workspace?.branch).toBe(BRANCH);
  });

  it("an opener without a brief is recorded but does not move the thread into a worktree", async () => {
    const w = await boot([]);
    const t = await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, openerThreadId: w.home });
    expect(t.openerThreadId).toBe(w.home);
    expect(t.handoff).toBeUndefined();
    expect(t.workspace?.path).toBe(repo!.dir);
    expect(featBranches()).toEqual([]);
  });

  it("two concurrent handoffs that both fail leave no thread behind and the retry works", async () => {
    const w = await boot([fauxAssistantMessage("OK")]);
    repo!.git(["branch", BRANCH]);
    const body = { kind: "feature" as const, workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home };
    const results = await Promise.allSettled([w.client.createThread!("testwolf", body), w.client.createThread!("testwolf", body)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect((await w.client.listThreads("testwolf")).filter((x) => x.kind === "feature")).toEqual([]);
    repo!.git(["branch", "-D", BRANCH]);
    const t = await w.client.createThread!("testwolf", body);
    expect(t.workspace?.branch).toBe(BRANCH);
  });

  it("two handoffs at once make one thread and one branch and deliver both briefs", async () => {
    const w = await boot([fauxAssistantMessage("A"), fauxAssistantMessage("B")]);
    const [a, b] = await Promise.all([
      w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "brief one", openerThreadId: w.home }),
      w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "brief two", openerThreadId: w.home }),
    ]);
    expect(b.id).toBe(a.id);
    await vi.waitFor(async () => expect(await userTexts(w, a.id)).toHaveLength(2));
    await drain(w, a.id);
    // the call that did not create the thread may carry the cwd-move note when its handoff made the worktree
    const briefs = await userTexts(w, a.id);
    expect(briefs.some((x) => x.endsWith("brief one"))).toBe(true);
    expect(briefs.some((x) => x.endsWith("brief two"))).toBe(true);
    expect((await w.client.listThreads("testwolf")).filter((x) => x.kind === "feature")).toHaveLength(1);
    expect(featBranches()).toEqual([BRANCH]);
  });

  describe("when recording the opener fails", () => {
    const failing = (state: { fail: boolean }) => () => {
      if (state.fail) throw new Error("opener save failed");
    };

    it("a waiter's failed opener save does not discard the creator's thread or its brief", async () => {
      const state = { fail: true };
      const w = await boot([fauxAssistantMessage("OK")], failing(state));
      // the creator sends no opener, so only the waiter reaches the failing save
      const creator = w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "creator brief" });
      // sent right behind it, while the thread is still being opened: this call waits on the creator's open
      const waiter = w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "waiter brief", openerThreadId: "waiter" });
      await expect(waiter).rejects.toThrow(/opener save failed/);
      const t = await creator;
      await drain(w, t.id);
      expect((await w.client.listThreads("testwolf")).filter((x) => x.kind === "feature").map((x) => x.id)).toEqual([t.id]);
      expect((await userTexts(w, t.id)).some((x) => x.endsWith("creator brief"))).toBe(true);
    });

    it("leaves no worktree or branch behind, so a retry succeeds", async () => {
      const state = { fail: true };
      const w = await boot([fauxAssistantMessage("OK")], failing(state));
      const body = { kind: "feature" as const, workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home };
      await expect(w.client.createThread!("testwolf", body)).rejects.toThrow(/opener save failed/);
      expect(featBranches()).toEqual([]);
      expect(repo!.git(["worktree", "list"]).split("\n")).toHaveLength(1);
      state.fail = false;
      const t = await w.client.createThread!("testwolf", body);
      expect(t.workspace?.branch).toBe(BRANCH);
      expect(t.openerThreadId).toBe(w.home);
    });

    it("announces the discarded thread as closed so the console drops it", async () => {
      const state = { fail: true };
      const w = await boot([], failing(state));
      const events: Array<{ type: string; thread?: { id: string; closed?: boolean } }> = [];
      const ctl = new AbortController();
      void (async () => {
        for await (const e of w.client.v1.wolves.activity({ path: { name: "testwolf" } }, { signal: ctl.signal })) events.push(e as never);
      })().catch(() => {});
      await expect(w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: w.home })).rejects.toThrow(
        /opener save failed/,
      );
      const id = `testwolf/feature-${FEATURE}`;
      await vi.waitFor(() => expect(events.some((e) => e.type === "thread-updated" && e.thread?.id === id && e.thread.closed === true)).toBe(true));
      ctl.abort();
    });
  });

  it("the opener and the worktree survive a restart", async () => {
    const first = await boot([fauxAssistantMessage("ONE")]);
    const t = await first.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE, firstPrompt: "go", openerThreadId: first.home });
    await drain(first, t.id);
    const root = first.root;
    await first.wolf.close();
    rootsToRemove.push(root);
    tw = await startTestWolf({ script: [], root, workspace: repo!.dir, yaml: yamlFor(repo!) });
    const listed = (await tw.client.listThreads("testwolf")).find((x) => x.id === t.id);
    expect(listed?.openerThreadId).toBe(first.home);
    expect(listed?.workspace?.branch).toBe(BRANCH);
  });
});
