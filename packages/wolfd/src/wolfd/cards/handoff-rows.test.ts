/** The hand-off row's life: answered, failed, restarted. The thread opening and the home thread are stand-ins. */
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Card } from "@wolfpack/protocol";
import { createHandoffRows } from "./handoff-rows.js";

const ID = "work-wolfpack-abc1234";
const YES = { confirm: { value: true } };
const NO = { confirm: { value: false } };
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDen = () => {
  const d = mkdtempSync(join(tmpdir(), "handoff-rows-"));
  dirs.push(d);
  return d;
};
const settle = () => new Promise((r) => setTimeout(r, 10));

function rig(den = tempDen()) {
  const cards = new Map<string, Card>();
  const told: string[] = [];
  const opened: string[] = [];
  const activity: string[] = [];
  const next: { open?: () => Promise<void>; submit?: () => Promise<void> } = {};
  const rows = createHandoffRows({
    den,
    homeId: "w/home",
    home: () => ({
      raiseClassifierCard: (id, card) => void cards.set(id, card),
      closeClassifierCard: (id) => void cards.delete(id),
      hasUserMessage: (start, end) => told.some((t) => t.startsWith(start) && t.endsWith(end)),
      submit: async (text) => {
        await next.submit?.();
        told.push(text);
      },
    }),
    opener: () => ({
      handoffPreview: async () => ({ autoship: false }),
      open: async (workId) => {
        await next.open?.();
        opened.push(workId);
        return { id: "w/feat-1", created: true, handoff: { accepted: true }, workspace: { branch: "feat/abc" } } as never;
      },
    }),
    opened: (workId) => void activity.push(workId),
    onError: () => {},
  });
  const ask = () => rows.ask(ID, "Plan it", { autoship: false });
  const callId = () => [...cards.keys()][0]!;
  const meta = () => cards.get(callId())!.meta!;
  return { den, rows, cards, told, opened, activity, next, ask, callId, meta };
}

describe("a hand-off row", () => {
  it("is one per feature, on a file only its owner can read", () => {
    const r = rig();
    expect([r.ask(), r.ask()]).toEqual([true, false]);
    expect(r.cards.size).toBe(1);
    expect(statSync(join(r.den, "handoff-rows.json")).mode & 0o777).toBe(0o600);
  });

  it("on a yes opens the thread once, closes and tells home", async () => {
    const r = rig();
    r.ask();
    const id = r.callId();
    await r.rows.answer(id, YES);
    await settle();
    expect(r.opened).toEqual([ID]);
    expect(r.cards.size).toBe(0);
    expect(r.activity).toEqual([ID]);
    expect(r.told).toEqual([
      `Handed off ${ID}: thread w/feat-1, branch feat/abc, created, pointer accepted. It works on its own; do not poll.\nDo not call thread_open again for it.\n\n[handoff-row id=${id} work=${ID} outcome=opened]`,
    ]);
  });

  it.each([
    ["a no", NO],
    ["a skip", undefined],
  ])("on %s opens nothing and tells home", async (_name, answers) => {
    const r = rig();
    r.ask();
    const id = r.callId();
    await r.rows.answer(id, answers);
    await settle();
    expect(r.opened).toEqual([]);
    expect(r.cards.size).toBe(0);
    expect(r.told).toEqual([
      `The owner declined the hand-off of ${ID}. Nothing was opened. Do not ask again unless they bring it up.\n\n[handoff-row id=${id} work=${ID} outcome=declined]`,
    ]);
    await expect(r.rows.answer(id, YES)).rejects.toMatchObject({ code: "not_found" });
  });

  it("stays with the reason when opening fails, and the next yes opens it", async () => {
    const r = rig();
    r.ask();
    r.next.open = () => Promise.reject(new Error("fatal: /srv/repo/.git is locked\nat stack"));
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.meta()).toMatchObject({
      error: "Could not open the thread. Nothing was handed off. Answer again to retry, or check the wolf's log if it keeps failing.",
    });
    expect(r.meta().state).toBeUndefined();
    expect(r.told).toEqual([]);
    r.next.open = undefined;
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.opened).toEqual([ID]);
  });

  it("is raised again after a restart, without 'opening' when the restart cut an open short", async () => {
    const r = rig();
    r.ask();
    const before = rig(r.den);
    before.rows.restore();
    expect(before.callId()).toBe(r.callId());
    before.next.open = () => new Promise<void>(() => {});
    await before.rows.answer(before.callId(), YES);
    expect(before.meta()).toMatchObject({ state: "opening" });
    const after = rig(r.den);
    after.rows.restore();
    expect(after.meta().state).toBeUndefined();
    await after.rows.answer(after.callId(), YES);
    await settle();
    expect(after.opened).toEqual([ID]);
  });

  it("tells home of a no after a restart when it could not before, and only once", async () => {
    const r = rig();
    r.ask();
    r.next.submit = () => Promise.reject(new Error("chat is off"));
    await r.rows.answer(r.callId(), NO);
    await settle();
    const after = rig(r.den);
    after.rows.restore();
    await settle();
    expect(after.told).toHaveLength(1);
    const third = rig(r.den);
    third.rows.restore();
    await settle();
    expect(third.told).toEqual([]);
  });
});
