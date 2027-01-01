/**
 * Subagents on a real wolf (startTestWolf: real sqlite + pi-durable, one scripted model answering every conversation):
 * spawn -> child thread -> result steer to the parent, resume, depth 1, questions to the parent, stop, restart.
 */
import { answerPaged } from "../../testing/test-ask-call.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnyThreadSummary, WolfEvent } from "@wolfpack/protocol";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";
import { readChildren, writeChildren } from "../../testing/child-registry.js";
import type { Children } from "../children.js";
import { cancelIfStopped } from "../child-start.js";
import { finishStopped } from "../child-turns.js";
import { childThreadsFile } from "../store/child-threads-store.js";

let tw: TestWolf | undefined;
const roots: string[] = [];
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

interface Call {
  child: boolean;
  /** The whole request (system prompt, tool declarations, messages) as text. */
  request: string;
  last: string;
}

/** One scripted model for every conversation: answers by who is asking (a child's prompt says so) and what was said last. */
function scriptedAgents(opts: { gate?: Promise<void>; parentGate?: Promise<void>; answerGate?: Promise<void> } = {}): {
  step: FauxResponseStep;
  calls: Call[];
} {
  const calls: Call[] = [];
  const step: FauxResponseStep = async (ctx, options) => {
    const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
    const child = system.includes("You are the sub-agent");
    const last = ctx.messages[ctx.messages.length - 1];
    const lastText =
      typeof last.content === "string"
        ? last.content
        : (last.content as Array<{ type: string; text?: string }>).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");
    calls.push({ child, request: JSON.stringify(ctx.messages), last: lastText });
    const tool = (name: string, args: Record<string, unknown>) => fauxAssistantMessage(fauxToolCall(name, args as never), { stopReason: "toolUse" });
    if (!child) {
      if (lastText.startsWith("The user submitted")) await opts.answerGate;
      if (last.role === "toolResult") return fauxAssistantMessage(`ok:${last.toolName}`);
      const spawn = /^spawn(?:\[(\w+)\])?: (.*)$/s.exec(lastText);
      if (spawn) return tool("subagent", { agent: "tester", task: spawn[2], ...(spawn[1] ? { name: spawn[1] } : {}) });
      const msg = /^message\[(\w+)\]: (.*)$/s.exec(lastText);
      if (msg) return tool("subagent_message", { name: msg[1], message: msg[2] });
      const stop = /^stop\[(\w+)\]$/.exec(lastText);
      if (stop) return tool("subagent_stop", { name: stop[1] });
      if (lastText === "slowcard") {
        await opts.parentGate;
        return tool("ask", { pages: [{ title: "Question", questions: [{ id: "answer", ask: "Proceed?", kind: "free", required: true }] }] });
      }
      if (lastText === "card")
        return tool("ask", { pages: [{ title: "Question", questions: [{ id: "answer", ask: "Proceed?", kind: "free", required: true }] }] });
      if (lastText === "thread-id") return tool("bash", { command: 'printf %s "\$WOLFPACK_THREAD_ID"' });
      if (lastText === "list") return tool("subagents_list", {});
      if (lastText === "try-nested") return tool("subagent", { agent: "tester", task: "nested" });
      if (/Sub-agent "\w+" asks/.test(lastText)) return tool("subagent_message", { name: "tester", message: "use main" });
      if (/Sub-agent "\w+" (completed|failed|was stopped)/.test(lastText)) return fauxAssistantMessage("parent saw the result");
      return fauxAssistantMessage(`parent: ${lastText.slice(0, 40)}`);
    }
    if (last.role === "toolResult") return fauxAssistantMessage(`child finished after ${last.toolName}`);
    if (lastText.includes("ASK"))
      return tool("ask", { pages: [{ title: "Question", questions: [{ id: "answer", ask: "Which branch?", kind: "free", required: true }] }] });
    if (lastText.includes("CHOICE"))
      return tool("ask", {
        pages: [
          {
            title: "Branching",
            questions: [
              {
                id: "strategy",
                ask: "Which strategy?",
                kind: "single",
                required: true,
                context: "The repo has two long-lived branches.",
                choices: [
                  { label: "Rebase", value: "rebase", tradeoff: "clean history, rewrites hashes" },
                  { label: "Merge", value: "merge", tradeoff: "keeps hashes, noisy history" },
                ],
              },
            ],
          },
        ],
      });
    if (lastText.includes("NEST")) return tool("subagent", { agent: "tester", task: "grandchild" });
    if (lastText.includes("SLOW")) {
      // Held until the gate opens or the request is cancelled (a stop, a shutdown).
      const signal = options?.signal;
      await Promise.race([opts.gate, new Promise<void>((r) => signal?.addEventListener("abort", () => r()))]);
      if (signal?.aborted) return fauxAssistantMessage("", { stopReason: "aborted" });
      return fauxAssistantMessage("child slow done");
    }
    return fauxAssistantMessage(`CHILD_RESULT(${lastText.slice(0, 40)})`);
  };
  return { step, calls };
}

const many = (step: FauxResponseStep): FauxResponseStep[] => Array.from({ length: 40 }, () => step);

const profile = (tools: string) =>
  `---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: ${tools}\n---\n\nYou are a test agent. Do what the brief says.\n`;
const PROFILE = "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read, grep\n---\n\nYou are a test agent. Do what the brief says.\n";

async function boot(
  agents: { step: FauxResponseStep },
  root?: string,
  modelRelease?: (sessionId: string) => void,
  extra: { homeFocus?: boolean } = {},
): Promise<TestWolf> {
  // The wolf's own roster layer, <wolf-home>/agent/agents, exists before boot: the roster is part of the home prompt.
  const home = root ?? mkdtempSync(join(tmpdir(), "test-wolf-"));
  const dir = join(home, "agent", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "tester.md"), PROFILE);
  const w = await startTestWolf({ script: many(agents.step), root: home, ...extra, ...(modelRelease ? { modelRelease } : {}) });
  return w;
}

const drain = async (w: TestWolf, id: string) => {
  for await (const _ of w.client.watchTurn(id));
};
const texts = async (w: TestWolf, id: string) => (await w.client.getThread(id)).messages.map((m) => m.text);
const kids = (w: TestWolf, parent = w.home) => w.client.listChildren!(parent);

/** Ask the parent to do something and wait for its turn to end. */
async function say(w: TestWolf, text: string, id = w.home): Promise<void> {
  await w.client.submit(id, text, { whenBusy: "reject" });
  await drain(w, id);
}

/** Wait until the parent is idle and has seen `n` messages starting with `prefix`. */
const parentSaw = (w: TestWolf, prefix: string, n = 1, id = w.home) =>
  vi.waitFor(
    async () => {
      const d = await w.client.getThread(id);
      expect(d.busy).toBe(false);
      expect(d.messages.filter((m) => m.role === "user" && m.text.startsWith(prefix))).toHaveLength(n);
    },
    { timeout: 8000 },
  );

async function settledChild() {
  const root = mkdtempSync(join(tmpdir(), "test-wolf-"));
  roots.push(root);
  const w = (tw = await boot(scriptedAgents(), root));
  await say(w, "spawn: look at the cache layer");
  await parentSaw(w, 'Sub-agent "tester" completed');
  await vi.waitFor(() => expect(readChildren(w.wolf.config.den)[0].ownerTaskId).toBe(""), { timeout: 8000 });
  const [rec] = readChildren(w.wolf.config.den);
  return { w, thread: w.wolf.server.threads.get(rec.id)!, before: rec.tokens };
}

function useTokensUnsaved(thread: { recordUsage(tokens: number): void }, tokens: number): void {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  thread.recordUsage(tokens);
  vi.useRealTimers();
}

describe("spawn", () => {
  it("creates a child thread and the child's result reaches the parent as a steer that starts its turn", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    await say(tw, "spawn: look at the cache layer");

    const [child] = await kids(tw);
    expect(child).toMatchObject({ kind: "subagent", parentThreadId: tw.home, agent: "tester", title: "tester" });
    expect(child.id).not.toBe(tw.home);
    expect((await tw.client.listThreads("testwolf", { all: true })).map((t) => t.id)).toContain(child.id);

    await parentSaw(tw, 'Sub-agent "tester" completed');
    const home = await texts(tw, tw.home);
    expect(home[0]).toBe("spawn: look at the cache layer");
    expect(home.join("\n")).toContain("CHILD_RESULT(look at the cache layer)");
    expect(home.at(-1)).toBe("parent saw the result");

    // the child's thread is readable: its brief and its answer
    const detail = await tw.client.getThread(child.id);
    expect(detail.messages.map((m) => m.text)).toEqual(["look at the cache layer", "CHILD_RESULT(look at the cache layer)"]);
    expect(detail).toMatchObject({ kind: "subagent", parentThreadId: tw.home, state: "done" });
    expect(detail.finishedAt).toBeTruthy();
    expect((await kids(tw))[0]).toMatchObject({ state: "done", tokens: expect.any(Number) });

    // the ledger: the brief down, the result up, each with sender and time
    const ledger = await tw.client.getLedger!(child.id);
    expect(ledger.map((e) => [e.from, e.to, e.kind])).toEqual([
      ["parent", "child", "brief"],
      ["child", "parent", "result"],
    ]);
    expect(ledger[0].text).toBe("look at the cache layer");
    expect(Date.parse(ledger[0].at)).not.toBeNaN();
    expect(ledger.map((e) => e.id)).toEqual([1, 2]);
  });

  it("a child's token use still waiting to be saved is on disk after the wolf closes", async () => {
    const { w, thread, before } = await settledChild();
    useTokensUnsaved(thread, 100);
    await w.wolf.close();
    tw = undefined;
    expect(readChildren(w.wolf.config.den)[0].tokens).toBe(before + 100);
  });

  it("saves waiting token use even when a thread fails to close, and still reports that failure", async () => {
    const { w, thread, before } = await settledChild();
    const close = thread.close.bind(thread);
    vi.spyOn(thread, "close").mockImplementationOnce(async () => {
      useTokensUnsaved(thread, 100);
      await close();
      throw new Error("close failed");
    });
    await expect(w.wolf.close()).rejects.toThrow("close failed");
    tw = undefined;
    expect(readChildren(w.wolf.config.den)[0].tokens).toBe(before + 100);
  });

  it("a child resumed after a restart delivers its result when a late stop had cancelled its turn", async () => {
    let open!: () => void;
    const agents = scriptedAgents({ gate: new Promise<void>((r) => (open = r)) });
    const root = mkdtempSync(join(tmpdir(), "test-wolf-"));
    roots.push(root);
    tw = await boot(agents, root);
    await say(tw, "spawn: SLOW work");
    const { ctx } = (tw.wolf.server as unknown as { subagents: Children }).subagents;
    const rec = ctx.records[0];
    const thread = ctx.port.thread(rec.id)!;
    await vi.waitFor(() => expect(thread.isRunning).toBe(true), { timeout: 8000 });
    finishStopped(ctx, rec, "parent");
    const abort = thread.abort.bind(thread);
    vi.spyOn(thread, "abort").mockImplementationOnce(async () => {
      ctx.persist();
      await abort();
    });
    await cancelIfStopped(ctx, rec, thread);
    await drain(tw, rec.id);
    const file = childThreadsFile(tw.wolf.config.den);
    const atDeath = readFileSync(file, "utf8");
    await tw.stop();
    writeFileSync(file, atDeath);
    open();

    tw = await boot(agents, root);
    await say(tw, "message[tester]: carry on");
    await parentSaw(tw, 'Sub-agent "tester" completed');
  });

  it("the child starts fresh: the profile's prompt and the brief, none of the parent's history", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    await say(tw, "an earlier chat about PARENT_ONLY_TOPIC");
    await say(tw, "spawn: do the thing");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const childCalls = agents.calls.filter((c) => c.child);
    expect(childCalls.length).toBeGreaterThan(0);
    for (const c of childCalls) expect(c.request).not.toContain("PARENT_ONLY_TOPIC");
    expect(childCalls[0].request).toContain("You are a test agent. Do what the brief says.");
    expect(childCalls[0].last).toBe("do the thing");
  });

  it("names are unique among a parent's children, and the roster and children are listed", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    await say(tw, "spawn[tester]: one");
    await say(tw, "spawn[tester]: two");
    await parentSaw(tw, 'Sub-agent "tester', 2);
    expect((await kids(tw)).map((c) => c.title).sort()).toEqual(["tester", "tester-2"]);
    await say(tw, "list");
    const listed = (await tw.client.getThread(tw.home)).messages.flatMap((m) => m.tools ?? []).find((t) => t.name === "subagents_list");
    expect(listed?.result).toContain("tester [fast, background] — A scripted test agent");
    expect(listed?.result).toContain("scout");
    expect(listed?.result).toContain("Your sub-agents:");
    expect(listed?.result).toContain("tester-2 [tester] done");
  });

  it("refuses an unknown agent, a bad tier and a bad isolation without creating a thread", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    const results = async () => (await tw!.client.getThread(tw!.home)).messages.flatMap((m) => m.tools ?? []).map((t) => t.result);
    tw.scripted.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("subagent", { agent: "nope", task: "x" }), { stopReason: "toolUse" }),
      fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "x", model: "huge" }), { stopReason: "toolUse" }),
      fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "x", isolation: "moon" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    await say(tw, "go");
    const r = (await results()).join("\n");
    expect(r).toContain('You may not spawn the "nope" agent');
    expect(r).toContain("must be a tier");
    expect(r).toContain('isolation must be "worktree" or "none"');
    expect(await kids(tw)).toEqual([]);
  });
});

describe("depth 1", () => {
  it("a child is not offered the spawn tools; its parent is", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    await say(tw, "spawn: plain");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const spawnTools = ["subagent_message", "subagents_list", "subagent_stop", '"subagent"'];
    const parentCall = agents.calls.find((c) => !c.child)!;
    const childCall = agents.calls.find((c) => c.child)!;
    for (const t of spawnTools) expect(parentCall.request, `parent has ${t}`).toContain(t);
    for (const t of spawnTools) expect(childCall.request, `child has ${t}`).not.toContain(t);
    // what it does have: the profile's tools it can use, and the way to ask
    expect(childCall.request).toContain("brief");
    expect(childCall.request).toContain('"read"');
    expect(childCall.request).not.toContain('"bash"');
  });
});

describe("resume", () => {
  it("a message to a finished child resumes it and its next result is delivered again", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    await say(tw, "spawn: first job");
    await parentSaw(tw, 'Sub-agent "tester" completed');

    await say(tw, "message[tester]: now the second job");
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
    const home = (await texts(tw, tw.home)).join("\n");
    expect(home).toContain("CHILD_RESULT(first job)");
    expect(home).toContain("CHILD_RESULT(now the second job)");
    const [child] = await kids(tw);
    expect(child.state).toBe("done");
    expect((await tw.client.getLedger!(child.id)).map((e) => [e.from, e.kind])).toEqual([
      ["parent", "brief"],
      ["child", "result"],
      ["parent", "resume"],
      ["child", "result"],
    ]);
    // the child's own history carries on in the same thread
    expect((await texts(tw, child.id)).filter((t) => t.startsWith("CHILD_RESULT"))).toHaveLength(2);
  });

  it("the summary carries runStartedAt, reset on resume while startedAt stays", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    await say(tw, "spawn: first job");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const [first] = await kids(tw);
    expect(first.runStartedAt).toBe(first.startedAt);
    await new Promise((r) => setTimeout(r, 20));
    await say(tw, "message[tester]: now the second job");
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
    const [again] = await kids(tw);
    expect(again.startedAt).toBe(first.startedAt);
    expect(Date.parse(again.runStartedAt!)).toBeGreaterThan(Date.parse(first.startedAt!));
  });

  it("the parent's thread carries turnStartedAt only while a turn runs", async () => {
    let openParent!: () => void;
    const parentGate = new Promise<void>((r) => (openParent = r));
    tw = await boot(scriptedAgents({ parentGate }));
    expect((await tw.client.getThread(tw.home)).turnStartedAt).toBeUndefined();
    await tw.client.submit(tw.home, "slowcard", { whenBusy: "reject" });
    const busy = await tw.client.getThread(tw.home);
    expect(busy.busy).toBe(true);
    expect(Number.isNaN(Date.parse(busy.turnStartedAt!))).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect((await tw.client.getThread(tw.home)).turnStartedAt).toBe(busy.turnStartedAt); // stable within the turn
    openParent();
    await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).busy).toBe(false));
    await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).turnStartedAt).toBeUndefined());
  });

  it("the turn-start event carries the same server start as turnStartedAt (live and replayed)", async () => {
    let openParent!: () => void;
    const parentGate = new Promise<void>((r) => (openParent = r));
    tw = await boot(scriptedAgents({ parentGate }));
    await tw.client.submit(tw.home, "slowcard", { whenBusy: "reject" });
    const busy = await tw.client.getThread(tw.home);
    const seen: string[] = [];
    for await (const ev of tw.client.watchTurn(tw.home)) {
      if (ev.type === "turn-start" && ev.startedAt) seen.push(ev.startedAt);
      if (seen.length) break;
    }
    expect(seen[0]).toBe(busy.turnStartedAt);
    openParent();
    await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).busy).toBe(false));
  });

  it("a card answer: the turn it starts is busy with a turnStartedAt, the same value its turn-start event carries", async () => {
    let openAnswer!: () => void;
    const answerGate = new Promise<void>((r) => (openAnswer = r));
    tw = await boot(scriptedAgents({ answerGate }));
    await say(tw, "card");
    const [card] = (await tw.client.getThread(tw.home)).pendingCards!;
    expect((await tw.client.getThread(tw.home)).turnStartedAt).toBeUndefined();
    // sample the thread all through the answer: every busy sample (the answer gap included) has a turnStartedAt
    const samples: Array<{ status?: string; turnStartedAt?: string }> = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const d = await tw!.client.getThread(tw!.home);
        samples.push({ status: d.status, turnStartedAt: d.turnStartedAt });
        await new Promise((r) => setTimeout(r, 1));
      }
    })();
    await answerPaged(tw.client, tw.home, card.callId, { answer: { value: "yes" } });
    await vi.waitFor(() => expect(samples.some((x) => x.status === "busy")).toBe(true));
    await new Promise((r) => setTimeout(r, 30)); // sampled while the answer's turn is held
    const events: string[] = []; // a reattach now replays the running turn's buffer, turn-start first
    for await (const ev of tw.client.watchTurn(tw.home)) {
      if (ev.type === "turn-start" && ev.startedAt) events.push(ev.startedAt);
      if (events.length) break;
    }
    openAnswer();
    await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).busy).toBe(false));
    sampling = false;
    await sampler;
    const busy = samples.filter((x) => x.status === "busy");
    expect(busy.length).toBeGreaterThan(0);
    expect(busy.every((x) => x.turnStartedAt)).toBe(true);
    expect(new Set(busy.map((x) => x.turnStartedAt))).toEqual(new Set([events.at(-1)]));
    expect((await tw.client.getThread(tw.home)).turnStartedAt).toBeUndefined();
  });

  it("the operator can type into a child: it resumes, and the parent learns of the new result", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    await say(tw, "spawn: first job");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const [child] = await kids(tw);

    const ack = await tw.client.submit(child.id, "a manual correction", { whenBusy: "reject" });
    expect(ack.disposition).toBe("started");
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
    expect((await tw.client.getLedger!(child.id)).map((e) => [e.from, e.to, e.kind])).toEqual([
      ["parent", "child", "brief"],
      ["child", "parent", "result"],
      ["owner", "child", "resume"],
      ["child", "parent", "result"],
    ]);
    expect((await texts(tw, tw.home)).join("\n")).toContain("CHILD_RESULT(a manual correction)");
  });
});

describe("questions", () => {
  it("a child's brief goes to the parent, the child waits, and the parent's answer resumes it", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    await say(tw, "spawn: pick the branch, ASK first");

    await parentSaw(tw, 'Sub-agent "tester" asks');
    const [child] = await kids(tw);
    const home = (await texts(tw, tw.home)).join("\n");
    expect(home).toContain("Which branch?");
    expect(home).toContain('Reply with subagent_message({ name: "tester"');
    // the parent answered (the scripted parent calls subagent_message), and the child's answer reached it
    await parentSaw(tw, 'Sub-agent "tester" completed');
    expect((await tw.client.getLedger!(child.id)).map((e) => [e.from, e.to, e.kind])).toEqual([
      ["parent", "child", "brief"],
      ["child", "parent", "question"],
      ["parent", "child", "resume"],
      ["child", "parent", "result"],
    ]);
    // the question is the parent's to answer: it never reaches the operator's needs-you
    expect(await tw.client.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards)).toEqual([]);
  });

  it("the parent is shown a child's paged choice question with its page, context, choices and trade-offs", async () => {
    tw = await boot(scriptedAgents());
    await say(tw, "spawn: pick, CHOICE first");
    await parentSaw(tw, 'Sub-agent "tester" asks');
    const home = (await texts(tw, tw.home)).join("\n");
    expect(home).toContain("Branching");
    expect(home).toContain("Which strategy?");
    expect(home).toContain("The repo has two long-lived branches.");
    expect(home).toContain("Rebase");
    expect(home).toContain("clean history, rewrites hashes");
    expect(home).toContain("keeps hashes, noisy history");
    expect(home).toContain('Reply with subagent_message({ name: "tester"');
  });

  it("while it waits, the child is `waiting` and not needs-you", async () => {
    const agents = scriptedAgents();
    // the parent does not answer: a plain acknowledgement
    const base = agents.step as unknown as (ctx: never) => Promise<ReturnType<typeof fauxAssistantMessage>>;
    const quiet: FauxResponseStep = async (ctx) => {
      const r = await base(ctx as never);
      return JSON.stringify(r.content).includes('"subagent_message"') ? fauxAssistantMessage("I will think about it") : r;
    };
    tw = await boot({ step: quiet });
    await say(tw, "spawn: ASK me");
    await parentSaw(tw, 'Sub-agent "tester" asks');
    const [child] = await kids(tw);
    expect(child).toMatchObject({ state: "waiting", status: "idle" });
    expect((await tw.client.getThread(child.id)).pendingCards).toHaveLength(1);
    // the child's question now also reaches the needs-you list, and the parent's sheet queues it
    const listed = await tw.client.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards);
    expect(listed.map((c) => [c.threadId, c.source?.kind])).toEqual([[child.id, "subagent"]]);
    expect((await tw.client.getThread(tw.home)).pendingCards?.map((c) => c.threadId)).toEqual([child.id]);
    expect((await tw.client.getThread(tw.home)).status).toBe("needs-you");
  });

  /** A parent that never answers, so the child stays `waiting` with its card pending. */
  async function bootWaiting(): Promise<AnyThreadSummary> {
    const agents = scriptedAgents();
    const base = agents.step as unknown as (ctx: never) => Promise<ReturnType<typeof fauxAssistantMessage>>;
    const quiet: FauxResponseStep = async (ctx) => {
      const r = await base(ctx as never);
      return JSON.stringify(r.content).includes('"subagent_message"') ? fauxAssistantMessage("I will think about it") : r;
    };
    tw = await boot({ step: quiet });
    await say(tw, "spawn: ASK me");
    await parentSaw(tw, 'Sub-agent "tester" asks');
    const [child] = await kids(tw);
    expect(child.state).toBe("waiting");
    return child;
  }
  const answer = { answers: { answer: { value: "main" } } };
  type Mgr = { ctx: { discard(rec: unknown): Promise<void> }; closeChildrenOf(id: string): string[] };
  const mgr = (w: TestWolf) => (w.wolf.server as unknown as { subagents: Mgr }).subagents;
  const records = (w: TestWolf) => (w.wolf.server as unknown as { registry: { childSet: { records: Array<{ id: string }> } } }).registry.childSet.records;

  it("answering the child's card in the parent's sheet clears `waiting` and the parent's needs-you", async () => {
    const child = await bootWaiting();
    await answerPaged(tw!.client, child.id, (await tw!.client.getThread(child.id)).pendingCards![0].callId, answer.answers);
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).not.toBe("waiting"));
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
    const home = await tw!.client.getThread(tw!.home);
    expect(home.pendingCards).toBeUndefined();
    expect(home.status).not.toBe("needs-you");
  });

  it("a stopped child keeps its card, and answering it resumes the child", async () => {
    const child = await bootWaiting();
    await tw!.client.v1.threads.abort({ path: { id: child.id } });
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("stopped"));
    expect((await tw!.client.getThread(tw!.home)).pendingCards?.map((c) => c.threadId)).toEqual([child.id]);
    await answerPaged(tw!.client, child.id, (await tw!.client.getThread(child.id)).pendingCards![0].callId, answer.answers);
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
    expect((await tw!.client.getThread(tw!.home)).pendingCards).toBeUndefined();
  });

  it("discarding a child drops its card from the parent's sheet", async () => {
    const child = await bootWaiting();
    const parent = (
      tw!.wolf.server as unknown as { threads: Map<string, { observe(f: (e: { type: string; closed?: string }) => void): () => void }> }
    ).threads.get(tw!.home)!;
    const seen: Array<{ type: string; closed?: string }> = [];
    parent.observe((e) => seen.push(e)); // the parent's open sheet is told the card is gone, not left stale
    await mgr(tw!).ctx.discard(records(tw!).find((r) => r.id === child.id));
    const home = await tw!.client.getThread(tw!.home);
    expect(home.pendingCards).toBeUndefined();
    expect(home.status).not.toBe("needs-you");
    expect(seen.filter((e) => e.type === "card-settled")).toMatchObject([{ closed: "superseded" }]);
  });

  it("closing the parent feature drops its child's card from the parent's sheet", async () => {
    const agents = scriptedAgents();
    const base = agents.step as unknown as (ctx: never) => Promise<ReturnType<typeof fauxAssistantMessage>>;
    tw = await boot({
      step: (async (ctx) => {
        const r = await base(ctx as never);
        return JSON.stringify(r.content).includes('"subagent_message"') ? fauxAssistantMessage("later") : r;
      }) as FauxResponseStep,
    });
    const feature = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-clos0001" });
    await say(tw, "spawn: ASK me", feature.id);
    await parentSaw(tw, 'Sub-agent "tester" asks', 1, feature.id);
    expect((await tw.client.getThread(feature.id)).status).toBe("needs-you");
    const [kid] = await kids(tw, feature.id);
    await tw.client.v1.threads.abort({ path: { id: kid.id } }); // closing only settles a child that has stopped, failed or finished
    await vi.waitFor(async () => expect((await kids(tw!, feature.id))[0].state).toBe("stopped"));
    expect((await tw.client.getThread(feature.id)).pendingCards).toHaveLength(1); // stopping alone keeps it
    (tw.wolf.server as unknown as { closeFeatureThreads(i: string[]): string[] }).closeFeatureThreads(["work-wolfpack-clos0001"]);
    const after = await tw.client.getThread(feature.id);
    expect(after.pendingCards).toBeUndefined();
    expect(after.status).not.toBe("needs-you");
  });

  it("a parent cycle between threads does not hang the parent's sheet", async () => {
    const child = await bootWaiting();
    const threads = (tw!.wolf.server as unknown as { threads: Map<string, { summary: { parentThreadId?: string } }> }).threads;
    threads.get(tw!.home)!.summary.parentThreadId = child.id; // home <-> child
    const home = await tw!.client.getThread(tw!.home);
    expect(home.pendingCards?.map((c) => c.threadId)).toEqual([child.id]);
    delete threads.get(tw!.home)!.summary.parentThreadId;
  });
});

describe("listChildren default", () => {
  it("omits a child settled over 24 h ago, keeps a running and a recent settled one; all returns every child", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const agents = scriptedAgents({ gate });
    tw = await boot(agents);
    try {
      await say(tw, "spawn[old]: quick");
      await parentSaw(tw, 'Sub-agent "old" completed');
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 25 * 3600_000 });
      await say(tw, "spawn[recent]: quick");
      await parentSaw(tw, 'Sub-agent "recent" completed');
      await say(tw, "spawn[live]: SLOW work");
      await vi.waitFor(async () => expect((await tw!.client.listChildren!(tw!.home, { all: true })).some((c) => c.state === "running")).toBe(true));
      const states = async (all: boolean) => (await tw!.client.listChildren!(tw!.home, { all })).map((c) => c.state).sort();
      expect(await states(true)).toEqual(["done", "done", "running"]);
      expect(await states(false)).toEqual(["done", "running"]);
    } finally {
      vi.useRealTimers();
      open();
    }
  });
});

describe("stop", () => {
  it("subagent_stop cancels the child's turn; it can be resumed", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const agents = scriptedAgents({ gate });
    tw = await boot(agents);
    await say(tw, "spawn: SLOW work");
    await vi.waitFor(() => expect(agents.calls.some((c) => c.child)).toBe(true));
    const [child] = await kids(tw);
    expect(child.state).toBe("running");

    await say(tw, "stop[tester]");
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("stopped"));
    expect((await kids(tw))[0].finishedAt).toBeTruthy();
    expect((await tw.client.getThread(child.id)).busy).toBe(false);
    expect((await tw.client.getLedger!(child.id)).map((e) => [e.from, e.kind])).toEqual([
      ["parent", "brief"],
      ["parent", "stop"],
    ]);
    // a stopped child delivers no result to its parent
    expect((await texts(tw, tw.home)).some((t) => t.startsWith("Sub-agent"))).toBe(false);

    open();
    await say(tw, "message[tester]: carry on");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    expect((await kids(tw))[0].state).toBe("done");
  });

  it("the operator stops a child from the console: the parent is told", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const agents = scriptedAgents({ gate });
    tw = await boot(agents);
    await say(tw, "spawn: SLOW work");
    await vi.waitFor(() => expect(agents.calls.some((c) => c.child)).toBe(true));
    const [child] = await kids(tw);
    await tw.client.v1.threads.abort({ path: { id: child.id } });
    await parentSaw(tw, 'Sub-agent "tester" was stopped by the operator');
    expect((await kids(tw))[0].state).toBe("stopped");
    expect((await tw.client.getLedger!(child.id)).map((e) => [e.from, e.kind])).toEqual([
      ["parent", "brief"],
      ["owner", "stop"],
    ]);
    open();
  });
});

describe("a child that spawns", () => {
  it("is refused (it is not even offered the tool, and the manager refuses a call that gets through)", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    // the child's request has no spawn tools (above); the manager still refuses a call from a child's conversation
    await say(tw, "spawn: plain");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const manager = (tw.wolf.server as unknown as { subagents: { spawn(c: string, p: unknown): Promise<{ text: string; isError?: boolean }> } }).subagents;
    const [child] = await kids(tw);
    const conv = (await tw.wolf.engine.conversations.get(String(await conversationOf(tw, child))))!;
    const r = await manager.spawn(conv.id, { agent: "tester", task: "nested" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("cannot spawn");
    expect(await kids(tw, child.id)).toEqual([]);
  });
});

describe("a shell command", () => {
  it("sees its thread id in WOLFPACK_THREAD_ID (the CLI defaults --workspace from the spawning thread)", async () => {
    tw = await boot(scriptedAgents());
    await say(tw, "thread-id");
    const calls = (await tw.client.getThread(tw.home)).messages.flatMap((m) => m.tools ?? []);
    expect(calls.find((c) => c.name === "bash")?.result).toBe(tw.home);
  });
});

describe("spawning from home", () => {
  it("is refused without a workspace (no cwd, no pinned agent cwd, no focus), and allowed once home has a focus or a cwd is given", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents, undefined, undefined, { homeFocus: false });
    const manager = (tw.wolf.server as unknown as { subagents: { spawn(c: string, p: unknown): Promise<{ text: string; isError?: boolean }> } }).subagents;
    const conv = (tw.wolf.server as unknown as { home: { conv: { id: string } } }).home.conv;
    const refused = await manager.spawn(conv.id, { agent: "tester", task: "plain" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("without a workspace");
    expect(await kids(tw)).toEqual([]);
    const ok = await manager.spawn(conv.id, { agent: "tester", task: "plain", cwd: join(tw.root, "work") });
    expect(ok.isError).toBeUndefined();
  });
});

/** The conversation id behind a subagent thread (from the registry file). */
async function conversationOf(w: TestWolf, child: AnyThreadSummary): Promise<string> {
  const reg = { children: readChildren(w.wolf.config.den) };
  return reg.children.find((c) => c.id === child.id)!.conversationId;
}

describe("restart", () => {
  it("children are re-attached; one that was running finishes and still delivers to its parent", async () => {
    const root = mkdtempSync(join(tmpdir(), "subagents-restart-"));
    roots.push(root);
    let never!: () => void;
    const hold = new Promise<void>((r) => (never = r));
    const first = scriptedAgents({ gate: hold });
    tw = await boot(first, root);
    await say(tw, "spawn: SLOW across a restart");
    await vi.waitFor(() => expect(first.calls.some((c) => c.child)).toBe(true));
    const [child] = await kids(tw);
    expect(child.state).toBe("running");
    await tw.stop();
    tw = undefined;
    never();

    // a new process over the same den: the child's turn resumes (the model answers now), the result reaches the parent
    const second = scriptedAgents();
    tw = await boot(second, root);
    await parentSaw(tw, 'Sub-agent "tester" completed', 1);
    const after = await kids(tw);
    expect(after.map((c) => [c.id, c.state, c.parentThreadId])).toEqual([[child.id, "done", tw.home]]);
    expect((await texts(tw, tw.home)).join("\n")).toContain("child slow done");
    expect((await tw.client.getLedger!(child.id)).map((e) => e.kind)).toEqual(["brief", "result"]);
    // it kept its own configuration (not home's): still no spawn tools, still its profile's prompt
    const childCall = second.calls.find((c) => c.child)!;
    expect(childCall.request).not.toContain("subagent_message");
    expect(childCall.request).toContain("You are a test agent");

    // and it can still be resumed afterwards
    await say(tw, "message[tester]: after the restart");
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
  });

  it("a finished child and its ledger are still there", async () => {
    const root = mkdtempSync(join(tmpdir(), "subagents-restart-"));
    roots.push(root);
    tw = await boot(scriptedAgents(), root);
    await say(tw, "spawn: quick");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const [child] = await kids(tw);
    await tw.stop();
    tw = undefined;

    tw = await boot(scriptedAgents(), root);
    const [again] = await kids(tw);
    expect(again).toMatchObject({ id: child.id, state: "done", title: "tester", parentThreadId: tw.home });
    expect((await tw.client.getLedger!(child.id)).map((e) => e.kind)).toEqual(["brief", "result"]);
    expect((await texts(tw, child.id))[0]).toBe("quick");
  });
});

describe("wolf activity", () => {
  it("announces the child and its state changes as thread-updated", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    const seen: WolfEvent[] = [];
    const stop = new AbortController();
    void (async () => {
      for await (const ev of tw!.client.v1.wolves.activity({ path: { name: "testwolf" } }, { signal: stop.signal })) seen.push(ev);
    })().catch(() => {});
    await say(tw, "spawn: quick");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    stop.abort();
    const updates = seen.filter((e): e is Extract<WolfEvent, { type: "thread-updated" }> => e.type === "thread-updated").map((e) => e.thread);
    expect(updates[0]).toMatchObject({ kind: "subagent", state: "running", parentThreadId: tw.home });
    expect(updates.at(-1)).toMatchObject({ state: "done" });
  });
});

describe("a steer-triggered turn is as visible as a submitted one", () => {
  it("emits the busy/idle thread-status and the same stream frames a console subscriber follows", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }));
    const seen: WolfEvent[] = [];
    const stop = new AbortController();
    void (async () => {
      for await (const ev of tw!.client.v1.wolves.activity({ path: { name: "testwolf" } }, { signal: stop.signal })) seen.push(ev);
    })().catch(() => {});
    const status = () =>
      seen.filter((e) => e.type === "thread-status" && e.threadId === tw!.home).map((e) => (e as Extract<WolfEvent, { type: "thread-status" }>).status);
    await say(tw, "spawn: SLOW work");
    await vi.waitFor(() => expect(status().at(-1)).toBe("idle"), { timeout: 4000 });
    const before = status().filter((s) => s === "busy").length;

    // the child finishes later: its result arrives as a steer that starts a new parent turn (nobody submitted it)
    open();
    await vi.waitFor(() => expect(status().filter((s) => s === "busy")).toHaveLength(before + 1), { timeout: 4000 });
    await parentSaw(tw, 'Sub-agent "tester" completed');
    await vi.waitFor(() => expect(status().at(-1)).toBe("idle"));
    stop.abort();

    // a console attaching on that busy reads the turn from its first event to its end
    const events = [];
    for await (const ev of tw.client.watchTurn(tw.home)) events.push(ev);
    expect(events.find((e) => e.type !== "message")?.type).toBe("turn-start"); // a stored user message may stream first
    expect(events.at(-1)?.type).toBe("turn-end");
    expect(
      events
        .filter((e) => e.type === "text-delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("parent saw the result");
  });
});

// ------------------------------------------------------------------ robustness

type Mgr = {
  spawn(c: string, p: unknown): Promise<{ text: string; isError?: boolean }>;
  ctx: {
    persist(): void;
    opts: { retryBaseMs?: number; createOwned: (...a: never[]) => Promise<never>; releaseOwner: (id: string) => Promise<void> };
    port: { thread(id: string): { submit: (...a: never[]) => Promise<unknown> } | undefined };
  };
  releaseParent(id: string): Promise<void>;
};
const mgr = (w: TestWolf) => (w.wolf.server as unknown as { subagents: Mgr }).subagents;
const wolfdFile = (w: TestWolf, f: string) => join(w.wolf.config.den, "wolfd", f);
type Reg = { children: Array<Record<string, unknown> & { id: string; outbox: Array<{ n: number; id: string; text: string }> }> };
const readReg = (w: TestWolf): Reg => ({ children: readChildren(w.wolf.config.den) as never });
const writeReg = (w: TestWolf, reg: Reg): void => writeChildren(w.wolf.config.den, reg.children as never);
const newRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "subagents-robust-"));
  roots.push(root);
  return root;
};
const aside = (w: TestWolf, dir: string, prefix: string) => readdirSync(join(w.wolf.config.den, "wolfd", dir)).filter((f) => f.includes(prefix));

/** Boot, spawn one finished child, stop. Returns its thread id. */
async function finishedChild(root: string, text = "spawn: first"): Promise<{ child: string; marker: string }> {
  tw = await boot(scriptedAgents(), root);
  await say(tw, text);
  await parentSaw(tw, 'Sub-agent "tester" completed');
  const [c] = await kids(tw);
  const marker = /\[delivery ([^\]]+)\]/.exec((await texts(tw, tw.home)).join("\n"))![1];
  await tw.stop();
  tw = undefined;
  return { child: c.id, marker };
}

describe("persistence robustness", () => {
  it("a corrupt child-threads.json is moved aside and the wolf boots without children", async () => {
    const root = newRoot();
    await finishedChild(root);
    const den = join(root, "den");
    void den;
    tw = await boot(scriptedAgents(), root);
    await tw.stop();
    tw = undefined;
    // corrupt it (the first boot above re-saved nothing, so write over the real file)
    const probe = await boot(scriptedAgents(), root);
    writeFileSync(wolfdFile(probe, "child-threads.json"), "{ not json");
    await probe.stop();
    tw = await boot(scriptedAgents(), root);
    expect(await kids(tw)).toEqual([]);
    expect(aside(tw, ".", "child-threads.json.corrupt")).toHaveLength(1);
  });

  it("bad child records are skipped, good ones survive, missing fields default", async () => {
    const root = newRoot();
    const { child } = await finishedChild(root);
    const probe = await boot(scriptedAgents(), root);
    const file = wolfdFile(probe, "child-threads.json");
    const row = JSON.parse(readFileSync(file, "utf8")).threads[0];
    delete row.child.outbox;
    delete row.summary.tokens;
    writeFileSync(file, JSON.stringify({ threads: [row, { id: "x" }, null, { ...row, id: "y/1", summary: { ...row.summary, state: "levitating" } }] }));
    await probe.stop();
    tw = await boot(scriptedAgents(), root);
    const list = await kids(tw);
    expect(list.map((c) => c.id)).toEqual([child]);
    expect(list[0].tokens).toBe(0);
  });

  it("a corrupt ledger is moved aside; the route answers an empty ledger", async () => {
    const root = newRoot();
    const { child } = await finishedChild(root);
    tw = await boot(scriptedAgents(), root);
    const f = join(tw.wolf.config.den, "wolfd", "ledgers", `${child.replace(/[^A-Za-z0-9_-]/g, "_")}.jsonl`);
    const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
    writeFileSync(f, `${lines[0]}\nGARBAGE\n${lines[1]}\n`);
    expect(await tw.client.getLedger!(child)).toEqual([]);
    expect(aside(tw, "ledgers", ".corrupt-")).toHaveLength(1);
    // a torn last line (a crash mid-append) just loses that line
    writeFileSync(f, `${lines[0]}\n{"id":2,"at":`);
    expect((await tw.client.getLedger!(child)).map((e) => e.kind)).toEqual(["brief"]);
  });
});

describe("delivery", () => {
  it("restart with a non-empty outbox: an entry the parent already holds is only removed; a new one arrives once", async () => {
    const root = newRoot();
    const { child, marker } = await finishedChild(root);
    const probe = await boot(scriptedAgents(), root);
    const reg = readReg(probe);
    // crash between the steer and the outbox removal: the entry is still there, and marked sending
    reg.children[0].outbox = [
      { n: 50, id: marker, text: "duplicate of the delivered result" } as never,
      { n: 51, id: "fresh.51", text: 'Sub-agent "tester" completed (0s).\n\nsecond result' },
    ];
    writeReg(probe, reg);
    await probe.stop();
    tw = await boot(scriptedAgents(), root);
    await parentSaw(tw, "Sub-agent", 2);
    const all = (await texts(tw, tw.home)).join("\n");
    expect(all).not.toContain("duplicate of the delivered result");
    expect(all.split(`[delivery ${marker}]`)).toHaveLength(2);
    expect(all.split("[delivery fresh.51]")).toHaveLength(2);
    expect(readReg(tw).children.find((c) => c.id === child)!.outbox).toEqual([]);
  });

  it("finishing is one write: a done child always has its delivery queued (held parent)", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }));
    const snaps: Array<{ state: string; outbox: number }> = [];
    const m = mgr(tw);
    const persist = m.ctx.persist.bind(m.ctx);
    m.ctx.persist = () => {
      persist();
      for (const c of readReg(tw!).children) snaps.push({ state: String(c.state), outbox: c.outbox.length });
    };
    await say(tw, "spawn: SLOW work");
    await say(tw, "card"); // the parent is idle with an open card: nothing is delivered
    open();
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
    expect(snaps.some((x) => x.state === "done")).toBe(true);
    for (const x of snaps.filter((y) => y.state === "done")) expect(x.outbox).toBe(1);
    expect(readReg(tw).children[0].outbox).toHaveLength(1);
  });

  it("a result for an idle parent with an open card is held, then flushed when its next turn starts", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }));
    await say(tw, "spawn: SLOW work");
    await say(tw, "card");
    const [card] = (await tw.client.getThread(tw.home)).pendingCards!;
    open();
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
    await new Promise((r) => setTimeout(r, 200));
    expect((await texts(tw, tw.home)).some((t) => t.startsWith("Sub-agent"))).toBe(false);
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
    await answerPaged(tw.client, tw.home, card.callId, { answer: { value: "yes" } });
    await parentSaw(tw, 'Sub-agent "tester" completed');
    expect(readReg(tw).children[0].outbox).toEqual([]);
  });

  it("a result queued while the parent's turn runs, which ends with a card, is held (the card is not superseded) and delivered once after the answer", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let openParent!: () => void;
    const parentGate = new Promise<void>((r) => (openParent = r));
    tw = await boot(scriptedAgents({ gate, parentGate }));
    await say(tw, "spawn: SLOW work");
    await tw.client.submit(tw.home, "slowcard", { whenBusy: "reject" }); // the parent's turn is running
    open();
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
    expect(readReg(tw).children[0].outbox).toHaveLength(1);
    expect((await texts(tw, tw.home)).some((t) => t.startsWith("Sub-agent"))).toBe(false); // not steered into the running turn
    openParent();
    await vi.waitFor(async () => expect((await tw!.client.getThread(tw!.home)).pendingCards).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 300));
    const [card] = (await tw.client.getThread(tw.home)).pendingCards!;
    expect((await texts(tw, tw.home)).some((t) => t.startsWith("Sub-agent"))).toBe(false);
    expect((await tw.client.getThread(tw.home)).pendingCards).toHaveLength(1);
    await answerPaged(tw.client, tw.home, card.callId, { answer: { value: "yes" } });
    await parentSaw(tw, 'Sub-agent "tester" completed');
    await new Promise((r) => setTimeout(r, 200));
    expect((await texts(tw, tw.home)).filter((t) => t.startsWith("Sub-agent"))).toHaveLength(1);
    expect(readReg(tw).children[0].outbox).toEqual([]);
  });

  it("a restart while a result is held behind a card delivers it once, after the answer", async () => {
    const root = newRoot();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }), root);
    await say(tw, "spawn: SLOW work");
    await say(tw, "card");
    open();
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
    expect(readReg(tw).children[0].outbox).toHaveLength(1);
    await tw.stop();
    tw = await boot(scriptedAgents(), root);
    await new Promise((r) => setTimeout(r, 300));
    expect((await texts(tw, tw.home)).some((t) => t.startsWith("Sub-agent"))).toBe(false);
    const [card] = (await tw.client.getThread(tw.home)).pendingCards!;
    await answerPaged(tw.client, tw.home, card.callId, { answer: { value: "yes" } });
    await parentSaw(tw, 'Sub-agent "tester" completed');
    await new Promise((r) => setTimeout(r, 200));
    expect((await texts(tw, tw.home)).filter((t) => t.startsWith("Sub-agent"))).toHaveLength(1);
    expect(readReg(tw).children[0].outbox).toEqual([]);
  });

  it("a delivery that fails is retried with backoff and arrives once", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }));
    mgr(tw).ctx.opts.retryBaseMs = 20;
    await say(tw, "spawn: SLOW work");
    const parent = mgr(tw).ctx.port.thread(tw.home)!;
    const real = parent.submit.bind(parent);
    let failures = 0;
    parent.submit = async (...a: never[]) => {
      if (failures < 2) {
        failures++;
        throw new Error("transient");
      }
      return real(...a);
    };
    open();
    await parentSaw(tw, 'Sub-agent "tester" completed');
    expect(failures).toBe(2);
    expect((await texts(tw, tw.home)).filter((t) => t.startsWith("Sub-agent"))).toHaveLength(1);
  });

  it("a Not merged notice for a child whose worktree is gone is dropped, not replayed (work-wolfpack-UB6wVIT)", async () => {
    const root = newRoot();
    const { child } = await finishedChild(root);
    const probe = await boot(scriptedAgents(), root);
    const reg = readReg(probe);
    delete reg.children[0].workspace; // abandoned: worktree and branch removed
    reg.children[0].outbox = [{ n: 9, id: "stale.9", text: 'Sub-agent "tester" merge: Not merged: x. Nothing was changed.' }];
    writeReg(probe, reg);
    await probe.stop();
    tw = await boot(scriptedAgents(), root);
    await vi.waitFor(() => expect(readReg(tw!).children.find((c) => c.id === child)!.outbox).toEqual([]));
    expect((await texts(tw, tw.home)).join("\n")).not.toContain("[delivery stale.9]");
  });

  it("entries for a parent that is gone are dropped, with a ledger note", async () => {
    const root = newRoot();
    const { child } = await finishedChild(root);
    const probe = await boot(scriptedAgents(), root);
    const reg = readReg(probe);
    reg.children[0].parentThreadId = "testwolf/ghost";
    reg.children[0].outbox = [{ n: 9, id: "x.9", text: "lost" }];
    writeReg(probe, reg);
    await probe.stop();
    tw = await boot(scriptedAgents(), root);
    await vi.waitFor(() => expect(readReg(tw!).children[0].outbox).toEqual([]));
    expect((await tw.client.getLedger!(child)).some((e) => e.kind === "error" && e.text.includes("undeliverable"))).toBe(true);
  });
});

describe("resume crash window", () => {
  it("a resume whose submit never landed does not redeliver the previous answer", async () => {
    const root = newRoot();
    const { child } = await finishedChild(root);
    const probe = await boot(scriptedAgents(), root);
    const reg = readReg(probe);
    const count = (await probe.client.getThread(child)).messages.length;
    reg.children[0].resuming = { at: count }; // persisted, then the process died before the submit
    writeReg(probe, reg);
    await probe.stop();
    tw = await boot(scriptedAgents(), root);
    await new Promise((r) => setTimeout(r, 300));
    const [c] = await kids(tw);
    expect(c.state).toBe("done");
    expect((await texts(tw, tw.home)).filter((t) => t.startsWith("Sub-agent"))).toHaveLength(1);
    expect(readReg(tw).children[0].resuming).toBeUndefined();
  });

  it("a resume that landed and finished before the crash delivers its (new) answer", async () => {
    const root = newRoot();
    const { child } = await finishedChild(root);
    // run the resume for real, then pretend the process died before the result was recorded
    tw = await boot(scriptedAgents(), root);
    await say(tw, "message[tester]: again");
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
    const messages = (await tw.client.getThread(child)).messages.length;
    await tw.stop();
    tw = undefined;
    const probe = await boot(scriptedAgents(), root);
    const reg = readReg(probe);
    reg.children[0].resuming = { at: messages - 2 };
    reg.children[0].state = "running";
    writeReg(probe, reg);
    await probe.stop();
    tw = await boot(scriptedAgents(), root);
    await parentSaw(tw, 'Sub-agent "tester" completed', 3);
  });
});

describe("races", () => {
  it("a turn that finishes before the resume submit returns is not overwritten with running", async () => {
    tw = await boot(scriptedAgents());
    await say(tw, "spawn: first");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const [c] = await kids(tw);
    const child = mgr(tw).ctx.port.thread(c.id)!;
    const real = child.submit.bind(child);
    child.submit = async (...a: never[]) => {
      const ack = await real(...a);
      await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
      return ack;
    };
    await tw.client.submit(c.id, "quick", { whenBusy: "reject" });
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
    expect((await kids(tw))[0].state).toBe("done");
    expect(readReg(tw).children[0].resuming).toBeUndefined();
  });

  it("an operator resume right after done is not killed by the owner release", async () => {
    tw = await boot(scriptedAgents());
    await say(tw, "spawn: first");
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
    const [c] = await kids(tw);
    await tw.client.submit(c.id, "right away", { whenBusy: "reject" });
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
    expect((await texts(tw, c.id)).at(-1)).toBe("CHILD_RESULT(right away)");
  });

  it("a registered parent that is not attached keeps its outbox", async () => {
    const root = newRoot();
    await finishedChild(root);
    const probe = await boot(scriptedAgents(), root);
    const reg = readReg(probe);
    reg.children[0].outbox = [{ n: 9, id: "k.9", text: "keep me" }];
    writeReg(probe, reg);
    writeFileSync(
      wolfdFile(probe, "threads.json"),
      JSON.stringify({ threads: [{ id: "testwolf/feature-work-x-1", conversationId: "999", kind: "feature", workItemId: "work-x-1", title: "f" }] }),
    );
    reg.children[0].parentThreadId = "testwolf/feature-work-x-1";
    writeReg(probe, reg);
    await probe.stop();
    tw = await boot(scriptedAgents(), root);
    await new Promise((r) => setTimeout(r, 300));
    expect(readReg(tw).children[0].outbox).toHaveLength(1);
  });
});

describe("pi-durable contract", () => {
  it("a conversation whose owner task has ended still runs resumed turns (settle releases the owner on this)", async () => {
    tw = await boot(scriptedAgents());
    const m = tw.wolf.engine.conversations;
    const owned = await m.createOwned("1", { tools: [] });
    await m.releaseOwner(owned.taskId);
    await new Promise((r) => setTimeout(r, 200));
    await owned.conversation.submit({ input: "after release", whenBusy: "reject" });
    await vi.waitFor(async () => {
      const w = await owned.conversation.watch();
      const n = w.snapshot.entries.length;
      await w.stop();
      expect(n).toBeGreaterThanOrEqual(2);
    });
  });
});

describe("owner task lifecycle", () => {
  it("lives while the child is active, ends when it is done, and a resume still works", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }));
    await say(tw, "spawn: SLOW work");
    await vi.waitFor(() => expect(readReg(tw!).children).toHaveLength(1));
    expect(readReg(tw).children[0].ownerTaskId).not.toBe("");
    open();
    await parentSaw(tw, 'Sub-agent "tester" completed');
    await vi.waitFor(() => expect(readReg(tw!).children[0].ownerTaskId).toBe(""));
    await say(tw, "message[tester]: more");
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
  });

  it("a stop ends the owner task; releasing a parent stops its children and ends their owners", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }));
    await say(tw, "spawn: SLOW work");
    await vi.waitFor(() => expect(readReg(tw!).children).toHaveLength(1));
    await mgr(tw).releaseParent(tw.home);
    expect((await kids(tw))[0].state).toBe("stopped");
    expect(readReg(tw).children[0].ownerTaskId).toBe("");
    open();
  });

  it("a spawn that cannot start is undone: no record, no thread, owner ended", async () => {
    tw = await boot(scriptedAgents());
    const m = mgr(tw);
    const released: string[] = [];
    const realCreate = m.ctx.opts.createOwned;
    const realRelease = m.ctx.opts.releaseOwner;
    m.ctx.opts.releaseOwner = async (id) => {
      released.push(id);
      return realRelease(id);
    };
    m.ctx.opts.createOwned = (async (...a: never[]) => {
      const o = (await realCreate(...a)) as unknown as { conversation: { submit: unknown } };
      o.conversation.submit = async () => {
        throw new Error("no capacity");
      };
      return o as never;
    }) as never;
    await say(tw, "spawn: doomed");
    const results = (await tw.client.getThread(tw.home)).messages.flatMap((m) => m.tools ?? []).map((t) => t.result);
    expect(results.join("\n")).toContain("could not start");
    expect(await kids(tw)).toEqual([]);
    expect((await tw.client.listThreads("testwolf")).map((t) => t.kind)).toEqual(["home"]);
    expect(released).toHaveLength(1);
    expect(readReg(tw).children).toEqual([]);
  });
});

describe("thread list size", () => {
  it("omits settled subagent threads by default, keeps parents and running children, and `all` brings the settled ones back", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }));
    await say(tw, "spawn: SLOW work");
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("running"));
    const [child] = await kids(tw);

    const running = await tw.client.listThreads("testwolf");
    expect(running.map((t) => t.id)).toEqual(expect.arrayContaining([tw.home, child.id]));

    open();
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("done"));
    const settled = await tw.client.listThreads("testwolf");
    expect(settled.map((t) => t.id)).toEqual([tw.home]);
    const all = await tw.client.listThreads("testwolf", { all: true });
    expect(all.map((t) => t.id)).toEqual(expect.arrayContaining([tw.home, child.id]));
  });
});

describe("isolation of the tool set", () => {
  it("a parent's abort leaves its children running", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    tw = await boot(scriptedAgents({ gate }));
    await say(tw, "spawn: SLOW work");
    await vi.waitFor(async () => expect((await kids(tw!))[0].state).toBe("running"));
    await tw.client.v1.threads.abort({ path: { id: tw.home } });
    await new Promise((r) => setTimeout(r, 200));
    const [c] = await kids(tw);
    expect(c.state).toBe("running");
    expect((await tw.client.getThread(c.id)).busy).toBe(true);
    open();
    await parentSaw(tw, 'Sub-agent "tester" completed');
  });

  it("a profile that lists the spawn tools does not hand them to its child", async () => {
    const agents = scriptedAgents();
    tw = await boot(agents);
    writeFileSync(join(tw.root, "agent", "agents", "tester.md"), profile("read, subagent, subagent_message, subagents_list, subagent_stop, grep"));
    await say(tw, "spawn: plain");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const childCall = agents.calls.find((c) => c.child)!;
    for (const t of ["subagent_message", "subagents_list", "subagent_stop", '"subagent"']) expect(childCall.request).not.toContain(t);
  });
});

describe("model release", () => {
  const sessionIdOf = async (w: TestWolf, conversationId: string) => (await w.wolf.engine.conversations.providerSessionId(conversationId))!;

  it("a child settling releases its conversation's provider session; home never does; a resume works and releases again", async () => {
    const released: string[] = [];
    const agents = scriptedAgents();
    tw = await boot(agents, undefined, (id) => released.push(id));
    await say(tw, "spawn: first job");
    await parentSaw(tw, 'Sub-agent "tester" completed');
    const [child] = await kids(tw);
    const homeSession = await sessionIdOf(tw, (await tw.wolf.engine.conversations.root()).id);
    expect(homeSession).toBeTruthy();
    await vi.waitFor(() => expect(released).toHaveLength(1), { timeout: 4000 });
    const childSession = released[0];
    expect(childSession).not.toBe(homeSession);

    await say(tw, "message[tester]: second job");
    await parentSaw(tw, 'Sub-agent "tester" completed', 2);
    await vi.waitFor(() => expect(released).toEqual([childSession, childSession]), { timeout: 4000 });
    expect(released).not.toContain(homeSession);
    expect((await texts(tw, child.id)).filter((t) => t.startsWith("CHILD_RESULT"))).toHaveLength(2);
  });
});
