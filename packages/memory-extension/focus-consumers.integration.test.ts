/**
 * F9c task 4: the consumers of a thread's focus. Driven through a real sandboxed durable wolf (as observer.integration.test.ts);
 * the memory Engine is a fake observer. wolfd's side (moveFocus, the switch card, thread.closed) reaches the extension through
 * MemoryActions.stampThread / holdStamps / flushThread, which these tests call the way wolfd does.
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { takeSnapshot } from "@wolfpack/engine";
import { readStamps, threadOfConversation } from "@wolfpack/memory";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { memoryActionsFor } from "../../packages/wolfd/src/memory/actions.js";
import { conversationReaderFor } from "@wolfpack/engine/turn/conversation-reader.js";
import { fauxAssistantMessage } from "../../packages/wolfd/src/wolfd/testing/scripted-model.js";
import { parkExtension, startTestWolf, type TestWolf } from "../../packages/wolfd/src/wolfd/testing/test-wolf.js";
import { createFocusStore } from "@wolfpack/memory";
import createMemoryExtension from "./unified.js";

let tw: TestWolf | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await tw?.stop();
  tw = undefined;
});

const A = { workspace: "wolfpack", itemId: "work-w-AAAAAAA", since: "now" };
const B = { workspace: "wolfpack", itemId: "work-w-BBBBBBB", since: "now" };
const STAMP_A = { workspace: "wolfpack", itemId: "work-w-AAAAAAA" };
const STAMP_B = { workspace: "wolfpack", itemId: "work-w-BBBBBBB" };

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A fake observer: every classify call is recorded and yields one observation. */
function fakeObserver() {
  const prompts: string[] = [];
  const engine = {
    call: async (_step: string, schema: { parse: (v: unknown) => unknown }, args: { prompt: string }) => {
      prompts.push(args.prompt);
      return schema.parse({ observations: [{ timestamp: "2026-12-01 10:00", content: `Observation ${prompts.length}` }] });
    },
  } as unknown as Engine;
  return { engine, prompts };
}

/** Make the reported reply commit late: assistant entries stay out of the reads for 80 ms after each hook starts. */
function withLateCommit(ext: ReturnType<typeof createMemoryExtension>): ReturnType<typeof createMemoryExtension> {
  const after = ext.hooks!.afterResponse!;
  return {
    ...ext,
    hooks: {
      ...ext.hooks,
      afterResponse: (message, ctx) => {
        const started = Date.now();
        const reads = ctx.conversation!;
        const conversation = {
          ...reads,
          messagesSince: async (n?: number) => (await reads.messagesSince(n)).filter((m) => Date.now() - started > 80 || m.message.role !== "assistant"),
        };
        return after(message, { ...ctx, conversation });
      },
    },
  };
}

async function start(engine: Engine, script: string[], opts: { lateCommit?: boolean } = {}): Promise<TestWolf> {
  const live = mkdtempSync(join(tmpdir(), "fc-live-"));
  const work = join(live, "work");
  mkdirSync(join(work, "ledger"), { recursive: true }); // an empty live ledger
  mkdirSync(join(live, "ops"), { recursive: true });
  mkdirSync(join(live, "den"), { recursive: true });
  const dev = join(mkdtempSync(join(tmpdir(), "fc-dev-")), "snap");
  takeSnapshot({ source: { workDir: work, workBaseDir: join(work, "base"), opsDir: join(live, "ops"), denDir: join(live, "den") }, devRoot: dev });
  return startTestWolf({
    script: script.map((t) => fauxAssistantMessage(t)),
    yaml: `sandbox:\n  root: ${dev}\n`,
    hooks: {
      extensions: ({ config, den, env }) => [
        parkExtension,
        adaptToDurable(
          (opts.lateCommit ? withLateCommit : (e: ReturnType<typeof createMemoryExtension>) => e)(
            createMemoryExtension(
              { ...config.memory, engine },
              { wolfDen: den, wolfName: "testwolf", domains: ["wolfpack"], wolfConfig: { sandbox: config.sandbox }, env },
            ),
          ),
          { wolfDen: den, wolfName: "testwolf" },
        ),
      ],
    },
  });
}

const idsOf = async (den: string, role: string) =>
  (await conversationReaderFor(den)!.messagesSince(1, 0)).filter((m) => m.message.role === role).map((m) => m.entryId);
const stampOf = (den: string, entryId: number) => readStamps(den, threadOfConversation(den, 1)).get(`1:${entryId}`);

describe("focus consumers", { timeout: 20_000 }, () => {
  it("an entry written under A keeps A when the focus moves to B before its hook; a replayed focus change leaves it", async () => {
    tw = await start(fakeObserver().engine, ["first reply", "second reply"]);
    const den = tw.wolf.config.den;
    const actions = memoryActionsFor(den)!;
    createFocusStore(den).setForConversation(1, A);
    await tw.submit("first message");
    await waitFor(async () => (await idsOf(den, "assistant")).length >= 1);
    const reply1 = (await idsOf(den, "assistant"))[0]; // committed after its own hook ran: unstamped so far
    // wolfd's moveFocus: stamp what exists, then write the new focus.
    await actions.stampThread!(threadOfConversation(den, 1));
    createFocusStore(den).setForConversation(1, B);
    await actions.stampThread!(threadOfConversation(den, 1)); // thread.focus-changed replayed
    expect(stampOf(den, reply1)).toEqual(STAMP_A);
    await tw.submit("second message");
    await waitFor(async () => (await idsOf(den, "assistant")).length >= 2);
    const user2 = (await idsOf(den, "user"))[1];
    await waitFor(() => stampOf(den, user2) !== undefined);
    expect(stampOf(den, user2)).toEqual(STAMP_B);
    expect(stampOf(den, reply1)).toEqual(STAMP_A);
  });

  it("notes sent while a switch card is pending take the new focus when it settles", async () => {
    tw = await start(fakeObserver().engine, ["r1", "r2", "r3", "r4"]);
    const den = tw.wolf.config.den;
    const actions = memoryActionsFor(den)!;
    const thread = threadOfConversation(den, 1);
    createFocusStore(den).setForConversation(1, A);
    await tw.submit("first message");
    await actions.holdStamps!(thread, true); // the card is raised
    await tw.submit("held note one");
    await waitFor(async () => (await idsOf(den, "assistant")).length >= 2);
    const note1 = (await idsOf(den, "user"))[1];
    expect(stampOf(den, note1)).toBeUndefined(); // not stamped while the card is pending
    createFocusStore(den).setForConversation(1, B); // Yes: the switch lands, then the hold lifts
    await actions.holdStamps!(thread, false);
    await actions.stampThread!(thread);
    expect(stampOf(den, note1)).toEqual(STAMP_B);
  });

  it("notes sent while a switch card is pending keep the old focus when it is answered Stay", async () => {
    tw = await start(fakeObserver().engine, ["r1", "r2"]);
    const den = tw.wolf.config.den;
    const actions = memoryActionsFor(den)!;
    const thread = threadOfConversation(den, 1);
    createFocusStore(den).setForConversation(1, A);
    await tw.submit("first message");
    await actions.holdStamps!(thread, true);
    await tw.submit("held note");
    await waitFor(async () => (await idsOf(den, "assistant")).length >= 2);
    const note = (await idsOf(den, "user"))[1];
    await actions.holdStamps!(thread, false); // Stay: no focus change
    await actions.stampThread!(thread);
    expect(stampOf(den, note)).toEqual(STAMP_A);
  });

  it.each([
    { answer: "Yes", after: B, want: STAMP_B },
    { answer: "Stay", after: A, want: STAMP_A },
  ])(
    "notes sent while a switch card is pending are not observed until it settles; answered $answer they file with the settled focus",
    async ({ after, want }) => {
      const obs = fakeObserver();
      tw = await start(obs.engine, ["r1", "r2", "r3", "r4"]);
      const den = tw.wolf.config.den;
      const actions = memoryActionsFor(den)!;
      const thread = threadOfConversation(den, 1);
      const longText = (s: string) => `${s} ${"padding words to pass the observer minimum length ".repeat(3)}`;
      createFocusStore(den).setForConversation(1, A);
      await tw.submit(longText("first message"));
      await actions.holdStamps!(thread, true);
      await tw.submit(longText("HELDNOTE"));
      await waitFor(async () => (await idsOf(den, "assistant")).length >= 2);
      await new Promise((r) => setTimeout(r, 400)); // the held turn's observer run has had its chance
      expect(obs.prompts.some((p) => p.includes("HELDNOTE"))).toBe(false);
      createFocusStore(den).setForConversation(1, after);
      await actions.holdStamps!(thread, false);
      await actions.stampThread!(thread);
      await tw.submit(longText("third message"));
      await waitFor(() => obs.prompts.some((p) => p.includes("HELDNOTE")));
      const k = obs.prompts.findIndex((p) => p.includes("HELDNOTE")) + 1;
      await waitFor(async () => (await readFile(join(den, ".memory", "pool", "observations.jsonl"), "utf-8").catch(() => "")).includes(`Observation ${k}"`));
      const lines = (await readFile(join(den, ".memory", "pool", "observations.jsonl"), "utf-8"))
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { content: string; focus?: unknown });
      expect(lines.find((l) => l.content === `Observation ${k}`)?.focus).toEqual(want);
    },
  );

  it("a switch card nobody answers releases the stamp hold after 30 minutes", async () => {
    tw = await start(fakeObserver().engine, ["r1", "r2"]);
    const den = tw.wolf.config.den;
    const actions = memoryActionsFor(den)!;
    const thread = threadOfConversation(den, 1);
    createFocusStore(den).setForConversation(1, A);
    await tw.submit("first message");
    await actions.holdStamps!(thread, true);
    await tw.submit("held note");
    await waitFor(async () => (await idsOf(den, "assistant")).length >= 2);
    const note = (await idsOf(den, "user"))[1];
    await actions.stampThread!(thread);
    expect(stampOf(den, note)).toBeUndefined(); // still held
    const real = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(real + 31 * 60_000); // the injected clock: 31 minutes later
    await actions.stampThread!(thread);
    expect(stampOf(den, note)).toEqual(STAMP_A);
  });

  it("the reply that commits after the hook started is observed with the thread's focus", async () => {
    const obs = fakeObserver();
    tw = await start(obs.engine, [`reply ${"padding words to pass the observer minimum length ".repeat(3)}`], { lateCommit: true });
    const den = tw.wolf.config.den;
    createFocusStore(den).setForConversation(1, A);
    await tw.submit(`first message ${"padding words to pass the observer minimum length ".repeat(3)}`);
    await waitFor(async () => (await readFile(join(den, ".memory", "pool", "observations.jsonl"), "utf-8").catch(() => "")).includes("Observation 1"));
    await new Promise((r) => setTimeout(r, 500)); // any further chunk of the same run has been written
    const lines = (await readFile(join(den, ".memory", "pool", "observations.jsonl"), "utf-8"))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { content: string; focus?: unknown });
    expect(lines.map((l) => l.focus)).toEqual(lines.map(() => STAMP_A));
    const reply = (await idsOf(den, "assistant"))[0];
    expect(stampOf(den, reply)).toEqual(STAMP_A);
  });

  it("closing a thread observes what is left once; a replayed close observes nothing more", async () => {
    const obs = fakeObserver();
    tw = await start(obs.engine, ["ok"]);
    const den = tw.wolf.config.den;
    const actions = memoryActionsFor(den)!;
    createFocusStore(den).setForConversation(1, A);
    await tw.submit("short note"); // too short for the hooks to observe
    await waitFor(async () => (await idsOf(den, "assistant")).length >= 1);
    expect(obs.prompts).toHaveLength(0);
    const thread = threadOfConversation(den, 1);
    await actions.flushThread!(thread);
    expect(obs.prompts).toHaveLength(1);
    await actions.flushThread!(thread); // thread.closed replayed
    expect(obs.prompts).toHaveLength(1);
  });
});
