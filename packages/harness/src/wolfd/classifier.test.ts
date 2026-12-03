/**
 * The focus classifier (F13 task 6): after a turn it asks the fast model whether the owner's message stays in focus,
 * asks to switch focus (switch card) or is new work (scope card). One classifier card is pending per thread, the scope
 * card beats the switch card, and notes typed while a card is pending are held and filed when it settles. The model,
 * the Work API and the focus write are system boundaries and are stand-ins here.
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CardSchema } from "@wolfpack/protocol";
import { writeFocus, readFocus } from "@wolfpack/memory";
import { FocusClassifier, loadClassifierSettings, saveClassifierSettings, SWITCH_TOOL } from "./classifier.js";
import { loadMidBuildSettings } from "./mid-build-card.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const THREAD = "alpha/home";
const OLD = "work-acme-t1";
const NEW = "work-acme-t2";

function setup(verdicts: string[] = []) {
  const den = mkdtempSync(join(tmpdir(), "classifier-"));
  dirs.push(den);
  writeFocus(den, THREAD, { workspace: "acme", itemId: OLD, featureId: "work-acme-f1", since: "2026-12-01T00:00:00.000Z" });
  const queue = [...verdicts];
  const asked: Array<{ system: string; message: string }> = [];
  const created: Array<Record<string, unknown>> = [];
  const filed: Array<{ item: string; text: string }> = [];
  const focused: string[] = [];
  const events: string[] = [];
  const ctl = { failText: undefined as string | undefined };
  const c = new FocusClassifier({
    den,
    work: { createItem: async (i) => (created.push(i), { id: `work-acme-n${created.length}` }) },
    model: async (req) => (asked.push(req), queue.shift() ?? '{"verdict":"stay"}'),
    holdStamps: async (_t, on) => void events.push(on ? "hold" : "release"),
    switchFocus: async (_t, item) => void (focused.push(item), events.push("switch")),
    fileNote: async (item, text) => {
      if (text === ctl.failText) throw new Error("hub down");
      filed.push({ item, text });
      return true;
    },
  });
  return { ctl, den, c, asked, created, filed, focused, queue, events };
}

const SWITCH = JSON.stringify({ verdict: "switch", item: NEW, title: "Retry the howler" });
const SCOPE = JSON.stringify({ verdict: "scope", title: "Fix the ranger cache" });

/** One owner message, then the turn that answers it ends. */
async function turn(s: ReturnType<typeof setup>, text: string) {
  s.c.ownerMessage(THREAD, text);
  return s.c.turnEnd(THREAD);
}

describe("the focus classifier", () => {
  it("raises a scope card for new work and holds a second card back while it is pending", async () => {
    const s = setup([SCOPE, SCOPE]);
    const r = await turn(s, "also fix the ranger cache");
    if (r.kind !== "card") throw new Error(`expected a card, got ${r.kind}`);
    expect(CardSchema.safeParse(r.card).success).toBe(true);
    expect(r.card.tool).toBe("mid_build");
    expect((await turn(s, "and another thing")).kind).toBe("none");
    expect(s.asked).toHaveLength(1); // the model is not even asked while a card is pending
  });

  it("scope beats switch: a switch verdict never raises a card while the scope card is pending, and a scope verdict wins over a streak", async () => {
    const s = setup([SWITCH, SCOPE, SWITCH, SWITCH]);
    expect((await turn(s, "work on t2")).kind).toBe("none"); // one confident turn is not enough
    const scope = await turn(s, "also fix the cache");
    expect(scope.kind === "card" && scope.card.tool).toBe("mid_build");
    expect((await turn(s, "work on t2")).kind).toBe("none");
    expect((await turn(s, "work on t2")).kind).toBe("none");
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

  it("a scope card settled with add files held notes to the unchanged focus", async () => {
    const s = setup([SCOPE]);
    await turn(s, "also fix the ranger cache");
    s.c.ownerMessage(THREAD, "side note");
    await s.c.settle(THREAD, "mid_build", { choice: { value: "add" } });
    expect(s.created).toHaveLength(1);
    expect(s.filed).toEqual([{ item: OLD, text: "side note" }]);
    expect(readFocus(s.den, THREAD)?.itemId).toBe(OLD);
  });

  it("keeps a held note whose filing throws, and files it on the next settle", async () => {
    const s = setup([SCOPE, SCOPE]);
    await turn(s, "also fix the ranger cache");
    s.c.ownerMessage(THREAD, "first note");
    s.c.ownerMessage(THREAD, "second note");
    s.ctl.failText = "first note";
    await s.c.skip(THREAD);
    expect(s.filed).toEqual([{ item: OLD, text: "second note" }]);
    s.ctl.failText = undefined;
    await turn(s, "again");
    await s.c.skip(THREAD);
    expect(s.filed).toEqual([
      { item: OLD, text: "second note" },
      { item: OLD, text: "first note" },
    ]);
  });

  it("does not drop held notes while the focus has no item", async () => {
    const s = setup([SCOPE, SCOPE]);
    await turn(s, "also fix the ranger cache");
    s.c.ownerMessage(THREAD, "keep me");
    writeFocus(s.den, THREAD, { workspace: "acme", since: "2026-12-01T00:00:00.000Z" });
    await s.c.skip(THREAD);
    expect(s.filed).toEqual([]);
    writeFocus(s.den, THREAD, { workspace: "acme", itemId: OLD, since: "2026-12-01T00:00:00.000Z" });
    await turn(s, "again");
    await s.c.skip(THREAD);
    expect(s.filed).toEqual([{ item: OLD, text: "keep me" }]);
  });

  it("raises no cards when switched off, and the auto options are off by default", async () => {
    const s = setup([SCOPE]);
    expect(loadClassifierSettings(s.den)).toEqual({ enabled: true, model: "fast" });
    expect(loadMidBuildSettings(s.den)).toEqual({ autoDetour: false });
    saveClassifierSettings(s.den, { enabled: false });
    expect((await turn(s, "also fix the ranger cache")).kind).toBe("none");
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
