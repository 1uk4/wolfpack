/**
 * The mid-build card: new work that is not part of a feature thread's focus raises a card with three choices, and each
 * choice does what it says. The work API is a stand-in that records the items it is asked to create (a system boundary).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CardSchema } from "@wolfpack/protocol";
import { writeFocus, readFocus } from "@wolfpack/memory";
import { loadHomeSettings, saveHomeSettings } from "./threads.js";
import { MidBuildCards, loadMidBuildSettings, saveMidBuildSettings, type MidBuildWork } from "./mid-build-card.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const THREAD = "alpha/feature-work-acme-f1";
const PROPOSAL = { title: "Fix the howler retry", body: "found while building" };

function setup() {
  const den = mkdtempSync(join(tmpdir(), "mid-build-"));
  dirs.push(den);
  writeFocus(den, THREAD, { workspace: "acme", itemId: "work-acme-t1", featureId: "work-acme-f1", since: "2026-12-01T00:00:00.000Z" });
  const created: Array<Record<string, unknown>> = [];
  const detours: string[] = [];
  const work: MidBuildWork = {
    createItem: async (i) => {
      created.push(i);
      return { id: `work-acme-n${created.length}` };
    },
  };
  const cards = new MidBuildCards({ den, work, detour: async (threadId, p) => void detours.push(`${threadId}:${p.title}`) });
  return { den, cards, created, detours };
}

describe("the mid-build card", () => {
  it("is a valid card with add, file elsewhere and detour, and holds one pending slot per thread", async () => {
    const { cards } = setup();
    const r = await cards.raise(THREAD, PROPOSAL);
    if (r.kind !== "card") throw new Error(`expected a card, got ${r.kind}`);
    expect(CardSchema.safeParse(r.card).success).toBe(true);
    const choice = r.card.fields.find((f) => f.id === "choice") as { options: Array<{ value: string }> };
    expect(choice.options.map((o) => o.value)).toEqual(["add", "file", "detour"]);
    expect(cards.pending(THREAD)).toEqual(PROPOSAL);
    // one classifier card pending at a time: a second proposal does not raise another
    expect((await cards.raise(THREAD, { title: "other" })).kind).toBe("pending");
  });

  it("add: creates a task under the feature", async () => {
    const { cards, created } = setup();
    await cards.raise(THREAD, PROPOSAL);
    const out = await cards.settle(THREAD, { choice: { value: "add" } });
    expect(created).toEqual([{ title: "Fix the howler retry", body: "found while building", kind: "task", parent: "work-acme-f1" }]);
    expect(out).toEqual({ choice: "add", itemId: "work-acme-n1" });
    expect(cards.pending(THREAD)).toBeUndefined();
  });

  it("file elsewhere: creates the item at the chosen target, under no feature", async () => {
    const { cards, created } = setup();
    await cards.raise(THREAD, PROPOSAL);
    const out = await cards.settle(THREAD, { choice: { value: "file" }, target: { value: "work-acme-backlog" } });
    expect(created).toEqual([{ title: "Fix the howler retry", body: "found while building", kind: "task", target: "work-acme-backlog" }]);
    expect(out).toEqual({ choice: "file", itemId: "work-acme-n1" });
  });

  it("file elsewhere with no target goes to the inbox", async () => {
    const { cards, created } = setup();
    await cards.raise(THREAD, PROPOSAL);
    await cards.settle(THREAD, { choice: { value: "file" }, target: { value: "  " } });
    expect(created[0]).toMatchObject({ target: "inbox" });
  });

  it("refuses a file target that is not a work id or the inbox, and the card stays pending", async () => {
    const { cards, created } = setup();
    await cards.raise(THREAD, PROPOSAL);
    await expect(cards.settle(THREAD, { choice: { value: "file" }, target: { value: "the backlog please" } })).rejects.toThrow(/work item id/);
    expect(created).toEqual([]);
    expect(cards.pending(THREAD)).toEqual(PROPOSAL);
  });

  it("detour: creates nothing and leaves the focus unchanged", async () => {
    const { den, cards, created, detours } = setup();
    const before = readFocus(den, THREAD);
    await cards.raise(THREAD, PROPOSAL);
    const out = await cards.settle(THREAD, { choice: { value: "detour" } });
    expect(created).toEqual([]);
    expect(detours).toEqual([`${THREAD}:Fix the howler retry`]);
    expect(out).toEqual({ choice: "detour" });
    expect(readFocus(den, THREAD)).toEqual(before);
  });

  it("a skipped card frees the slot and does nothing", async () => {
    const { cards, created } = setup();
    await cards.raise(THREAD, PROPOSAL);
    cards.skip(THREAD);
    expect(cards.pending(THREAD)).toBeUndefined();
    expect(created).toEqual([]);
  });

  it("raises nothing for a thread with no focus (nothing to be outside of)", async () => {
    const { cards } = setup();
    expect((await cards.raise("alpha/home", PROPOSAL)).kind).toBe("no-focus");
  });
});

describe("the auto settings", () => {
  it("are off by default", () => {
    const { den } = setup();
    expect(loadMidBuildSettings(den)).toEqual({ autoDetour: false });
  });

  it("auto-file files new work at its target without a card; auto-detour proceeds without a card", async () => {
    const { den, cards, created, detours } = setup();
    saveMidBuildSettings(den, { autoFile: "work-acme-backlog", autoDetour: false });
    expect(await cards.raise(THREAD, PROPOSAL)).toEqual({ kind: "auto", outcome: { choice: "file", itemId: "work-acme-n1" } });
    expect(created[0]).toMatchObject({ target: "work-acme-backlog" });
    saveMidBuildSettings(den, { autoDetour: true });
    expect(await cards.raise(THREAD, PROPOSAL)).toEqual({ kind: "auto", outcome: { choice: "detour" } });
    expect(detours).toHaveLength(1);
    expect(cards.pending(THREAD)).toBeUndefined();
  });

  it("are kept when the home composer settings are saved", () => {
    const { den } = setup();
    saveMidBuildSettings(den, { autoFile: "work-acme-backlog", autoDetour: true });
    saveHomeSettings(den, { ...loadHomeSettings(den), autoShip: true });
    expect(loadMidBuildSettings(den)).toEqual({ autoFile: "work-acme-backlog", autoDetour: true });
    expect(loadHomeSettings(den).autoShip).toBe(true);
  });
});

describe("the mid-build card and a stale focus (work-wolfpack-hnXDhRQ)", () => {
  const withState = (itemState: NonNullable<ConstructorParameters<typeof MidBuildCards>[0]["itemState"]>) => {
    const { den, created } = setup();
    const cards = new MidBuildCards({ den, work: { createItem: async (i) => (created.push(i), { id: "work-acme-n1" }) }, itemState });
    return { den, cards };
  };

  it("a focus on a shipped item raises no card and is cleared", async () => {
    const { den, cards } = withState(async () => ({ state: "done", title: "T1" }));
    expect((await cards.raise(THREAD, PROPOSAL)).kind).toBe("no-focus");
    expect(readFocus(den, THREAD)).toBeNull();
  });

  it("raises nothing and keeps the focus when the Work API is unreachable", async () => {
    const { den, cards } = withState(async () => ({ state: "unknown" }));
    expect((await cards.raise(THREAD, PROPOSAL)).kind).toBe("suppressed");
    expect(readFocus(den, THREAD)?.itemId).toBe("work-acme-t1");
  });

  it("does not raise the card again for a proposal the owner answered or dismissed", async () => {
    const { cards } = withState(async () => ({ state: "live" }));
    await cards.raise(THREAD, PROPOSAL);
    cards.skip(THREAD);
    expect((await cards.raise(THREAD, { title: "fix the HOWLER retry " })).kind).toBe("suppressed");
    expect((await cards.raise(THREAD, { title: "something else" })).kind).toBe("card");
  });
});
