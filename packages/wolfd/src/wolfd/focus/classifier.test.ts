/**
 * The focus classifier (F13 task 6): after a turn it asks the fast model whether the owner's message stays in focus,
 * asks to switch focus (switch card) or is anything else (no card). One classifier card is pending per thread, and notes typed while a card is pending are held and filed when it settles. The model,
 * the Work API and the focus write are system boundaries and are stand-ins here.
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CardSchema } from "@wolfpack/protocol";
import { createFocusStore } from "../adapters/focus-store.js";
import { readFocus } from "@wolfpack/memory";
import { FocusClassifier, loadClassifierSettings, saveClassifierSettings, SWITCH_TOOL } from "./classifier.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const THREAD = "alpha/home";
const OLD = "work-acme-t1";
const NEW = "work-acme-t2";

function setup(verdicts: string[] = []) {
  const den = mkdtempSync(join(tmpdir(), "classifier-"));
  dirs.push(den);
  createFocusStore(den).set(THREAD, { workspace: "acme", itemId: OLD, featureId: "work-acme-f1", since: "2026-12-01T00:00:00.000Z" });
  const queue = [...verdicts];
  const asked: Array<{ system: string; message: string }> = [];
  const filed: Array<{ item: string; text: string }> = [];
  const focused: string[] = [];
  const events: string[] = [];
  const ctl = { failText: undefined as string | undefined };
  const c = new FocusClassifier({
    den,
    focus: createFocusStore(den),
    model: async (req) => (asked.push(req), queue.shift() ?? '{"verdict":"stay"}'),
    holdStamps: async (_t, on) => void events.push(on ? "hold" : "release"),
    switchFocus: async (_t, item) => void (focused.push(item), events.push("switch")),
    fileNote: async (item, text) => {
      if (text === ctl.failText) throw new Error("hub down");
      filed.push({ item, text });
      return true;
    },
  });
  return { ctl, den, c, asked, filed, focused, queue, events };
}

const SWITCH = JSON.stringify({ verdict: "switch", item: NEW, title: "Retry the howler" });
const SCOPE = JSON.stringify({ verdict: "scope", title: "Fix the ranger cache" });

/** One owner message, then the turn that answers it ends. */
async function turn(s: ReturnType<typeof setup>, text: string) {
  s.c.ownerMessage(THREAD, text);
  return s.c.turnEnd(THREAD);
}

describe("the focus classifier", () => {
  it("a scope-type verdict raises no card and leaves the message with the thread", async () => {
    const s = setup([SCOPE, SCOPE]);
    s.c.ownerMessage(THREAD, "also fix the ranger cache");
    expect(await s.c.turnEnd(THREAD)).toEqual({ kind: "none" });
    expect(s.c.pending(THREAD)).toBeUndefined();
    expect(s.c.ownerMessage(THREAD, "and another thing")).toBe("seen"); // not held: nothing is pending
    expect(s.filed).toEqual([]);
  });

  it("raises the switch card after two confident turns; Yes focuses the new item and files held notes there", async () => {
    const s = setup([SWITCH, SWITCH]);
    await turn(s, "work on t2");
    const r = await turn(s, "yes, t2 please");
    if (r.kind !== "card") throw new Error(`expected a card, got ${r.kind}`);
    expect(r.card.tool).toBe(SWITCH_TOOL);
    expect(r.card.title).toBe("Switch focus to Retry the howler?");
    expect(s.c.ownerMessage(THREAD, "remember the demo flag")).toBe("held");
    await s.c.settle(THREAD, SWITCH_TOOL, { choice: { value: "yes" } });
    expect(s.focused).toEqual([NEW]);
    expect(s.filed).toEqual([{ item: NEW, text: "remember the demo flag" }]);
    expect(s.c.pending(THREAD)).toBeUndefined();
  });

  it("holds the thread's stamps while a switch card is pending and releases them only after the answer's focus write (Yes) or on Stay and dismiss", async () => {
    const yes = setup([SWITCH, SWITCH]);
    await turn(yes, "t2");
    await turn(yes, "t2");
    expect(yes.events).toEqual(["hold"]);
    await yes.c.settle(THREAD, SWITCH_TOOL, { choice: { value: "yes" } });
    expect(yes.events).toEqual(["hold", "switch", "release"]);
    const stay = setup([SWITCH, SWITCH]);
    await turn(stay, "t2");
    await turn(stay, "t2");
    await stay.c.settle(THREAD, SWITCH_TOOL, { choice: { value: "stay" } });
    expect(stay.events).toEqual(["hold", "release"]);
    const skipped = setup([SWITCH, SWITCH]);
    await turn(skipped, "t2");
    await turn(skipped, "t2");
    await skipped.c.skip(THREAD);
    expect(skipped.events).toEqual(["hold", "release"]);
  });

  it("a thread dropped or closed with a switch card pending releases the stamp hold and forgets the card", async () => {
    const s = setup([SWITCH, SWITCH, SWITCH]);
    await turn(s, "t2");
    await turn(s, "t2");
    await s.c.drop(THREAD);
    expect(s.events).toEqual(["hold", "release"]);
    expect(s.c.pending(THREAD)).toBeUndefined();
    await s.c.drop(THREAD); // nothing pending: no second release
    expect(s.events).toEqual(["hold", "release"]);
  });

  it("a thread closed with notes held files them to its focus item", async () => {
    const s = setup([SWITCH, SWITCH]);
    await turn(s, "t2");
    await turn(s, "t2");
    s.c.ownerMessage(THREAD, "note typed before close");
    await s.c.drop(THREAD);
    expect(s.filed).toEqual([{ item: OLD, text: "note typed before close" }]);
  });

  it("Stay leaves the focus and files held notes to the old focus, then cools down for 5 turns", async () => {
    const s = setup(Array<string>(9).fill(SWITCH));
    await turn(s, "t2");
    await turn(s, "t2");
    s.c.ownerMessage(THREAD, "note for later");
    await s.c.settle(THREAD, SWITCH_TOOL, { choice: { value: "stay" } });
    expect(s.focused).toEqual([]);
    expect(s.filed).toEqual([{ item: OLD, text: "note for later" }]);
    for (let i = 0; i < 5; i++) expect((await turn(s, "t2")).kind).toBe("none");
    expect((await turn(s, "t2")).kind).toBe("none"); // streak restarts after the cooldown
    expect((await turn(s, "t2")).kind).toBe("card");
  });

  it("keeps a held note whose filing throws, and files it on the next settle", async () => {
    const s = setup([SWITCH, SWITCH, SWITCH, SWITCH]);
    await turn(s, "t2");
    await turn(s, "t2");
    s.c.ownerMessage(THREAD, "first note");
    s.c.ownerMessage(THREAD, "second note");
    s.ctl.failText = "first note";
    await s.c.skip(THREAD);
    expect(s.filed).toEqual([{ item: OLD, text: "second note" }]);
    s.ctl.failText = undefined;
    await turn(s, "t2");
    await turn(s, "t2");
    await s.c.skip(THREAD);
    expect(s.filed).toEqual([
      { item: OLD, text: "second note" },
      { item: OLD, text: "first note" },
    ]);
  });

  it("does not drop held notes while the focus has no item", async () => {
    const s = setup([SWITCH, SWITCH, SWITCH, SWITCH]);
    await turn(s, "t2");
    await turn(s, "t2");
    s.c.ownerMessage(THREAD, "keep me");
    createFocusStore(s.den).set(THREAD, { workspace: "acme", since: "2026-12-01T00:00:00.000Z" });
    await s.c.skip(THREAD);
    expect(s.filed).toEqual([]);
    createFocusStore(s.den).set(THREAD, { workspace: "acme", itemId: OLD, since: "2026-12-01T00:00:00.000Z" });
    await turn(s, "t2");
    await turn(s, "t2");
    await s.c.skip(THREAD);
    expect(s.filed).toEqual([{ item: OLD, text: "keep me" }]);
  });

  it("loads an old settings file that still has autoDetour and autoFileTarget", () => {
    const s = setup();
    mkdirSync(join(s.den, "wolfd"), { recursive: true });
    writeFileSync(join(s.den, "wolfd", "home-settings.json"), JSON.stringify({ autoDetour: true, autoFileTarget: "inbox", focusClassifierModel: "haiku" }));
    expect(loadClassifierSettings(s.den)).toEqual({ enabled: true, model: "haiku" });
    saveClassifierSettings(s.den, { enabled: false });
    expect(loadClassifierSettings(s.den)).toEqual({ enabled: false, model: "haiku" });
  });

  it("raises no cards when switched off", async () => {
    const s = setup([SWITCH, SWITCH]);
    expect(loadClassifierSettings(s.den)).toEqual({ enabled: true, model: "fast" });
    saveClassifierSettings(s.den, { enabled: false });
    expect((await turn(s, "t2")).kind).toBe("none");
    expect(s.asked).toHaveLength(0);
  });

  it("asks the fast model with the editable prompt file when one exists", async () => {
    const s = setup([]);
    mkdirSync(join(s.den, "wolfd"), { recursive: true });
    writeFileSync(join(s.den, "wolfd", "focus-classifier-prompt.md"), "Custom rules for demo.");
    await turn(s, "hello");
    expect(s.asked[0]?.system).toContain("Custom rules for demo.");
    expect(s.asked[0]?.message).toContain("hello");
  });
});
