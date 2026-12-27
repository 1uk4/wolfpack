/** The hand-off row's life: answered, failed, restarted. The thread opening and the home thread are stand-ins. */
import { mkdtempSync, rmSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Card } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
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

type State = "none" | "exists" | "started" | "closed" | "unknown";

function rig(den = tempDen(), limits: { openTimeoutMs?: number; retryMs?: number } = {}) {
  const cards = new Map<string, Card>();
  const told: string[] = [];
  const opened: string[] = [];
  const activity: string[] = [];
  const next: {
    open?: () => Promise<void>;
    submit?: () => Promise<void>;
    close?: () => void;
    state?: State | ((needle: string) => State);
    title?: string;
    finished?: boolean;
    autoship?: boolean;
    thread?: { id: string; branch?: string };
    findThread?: () => Promise<{ id: string; branch?: string } | undefined>;
  } = {};
  const rows = createHandoffRows({
    den,
    homeId: "w/home",
    home: () => ({
      raiseClassifierCard: (id, card) => void cards.set(id, card),
      closeClassifierCard: (id) => {
        cards.delete(id);
        next.close?.();
      },
      hasUserMessage: (start, end) => told.some((t) => t.startsWith(start) && t.endsWith(end)),
      submit: async (text) => {
        told.push(text);
        await next.submit?.();
      },
    }),
    opener: () => ({
      item: async () => ({ ok: true, title: next.title ?? "Plan it", kind: "feature", domain: "wolfpack", ...(next.finished ? { finished: true } : {}) }),
      handoffPreview: async () => ({ autoship: next.autoship ?? false, autonomy: next.autoship ? "auto-ship" : "ask" }),
      handoffState: (_workId, needle) => (typeof next.state === "function" ? next.state(needle) : (next.state ?? "none")),
      handoffThread: async () => (next.findThread ? next.findThread() : next.thread),
      open: async (workId) => {
        await next.open?.();
        opened.push(workId);
        return { id: "w/feat-1", created: true, handoff: { accepted: true }, workspace: { branch: "feat/abc" } } as never;
      },
    }),
    refusal: (_workId, item) => (item.finished ? "it is finished." : undefined),
    opened: (workId) => void activity.push(workId),
    onError: () => {},
    ...limits,
  });
  const ask = () => rows.ask(ID, "Plan it", { autoship: false, autonomy: "ask" });
  const callId = () => [...cards.keys()][0]!;
  const meta = () => cards.get(callId())!.meta!;
  /** A yes whose open never returns: the wolf dies mid-open. */
  const hang = async () => {
    next.open = () => new Promise<void>(() => {});
    await rows.answer(callId(), YES);
    await settle();
  };
  return { den, rows, cards, told, opened, activity, next, ask, callId, meta, hang };
}
/** What `told` holds after a submit that never reached the home thread's history. */
const lost = (r: ReturnType<typeof rig>) => () => {
  r.told.pop();
  return Promise.reject(new Error("chat is off"));
};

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

  it("after a restart mid-open finishes the hand-off when the thread had taken the pointer", async () => {
    const r = rig();
    r.ask();
    await r.hang();
    const after = rig(r.den);
    after.next.state = "started";
    after.rows.restore();
    await settle();
    expect(after.cards.size).toBe(0);
    expect(after.opened).toEqual([]);
    expect(after.told.join()).toContain("outcome=opened");
  });

  it.each([
    ["created", "none" as const],
    ["reused", "exists" as const],
  ])("names the %s thread when an open that did not finish cleanly had delivered the pointer", async (how, was) => {
    const r = rig();
    r.next.state = was;
    r.next.thread = { id: "w/feat-1", branch: "feat/abc" };
    r.ask();
    const id = r.callId();
    r.next.open = () => {
      r.next.state = "started";
      return Promise.reject(new Error("boom"));
    };
    await r.rows.answer(id, YES);
    await settle();
    expect(r.told).toEqual([
      `Handed off ${ID}: thread w/feat-1, branch feat/abc, ${how}, pointer accepted. Opening it did not finish cleanly. It works on its own; do not poll.\nDo not call thread_open again for it.\n\n[handoff-row id=${id} work=${ID} outcome=opened]`,
    ]);
  });

  /** A rig whose open threw after the pointer was delivered to an existing thread. */
  const unclean = async (thread: () => Promise<{ id: string; branch?: string } | undefined>) => {
    const r = rig();
    r.next.state = "exists";
    r.next.findThread = thread;
    r.ask();
    r.next.open = () => {
      r.next.state = "started";
      return Promise.reject(new Error("boom"));
    };
    await r.rows.answer(r.callId(), YES);
    await settle();
    return r;
  };

  it("names a thread without a branch as (none), and none when the thread cannot be read", async () => {
    const bare = await unclean(async () => ({ id: "w/feat-1" }));
    expect(bare.told[0]).toContain(`Handed off ${ID}: thread w/feat-1, branch (none), reused, pointer accepted.`);
    const unreadable = await unclean(() => Promise.reject(new Error("git")));
    expect(unreadable.told[0]).toContain(`Handed off ${ID}: its thread has the pointer, though opening it did not finish cleanly.`);
    expect(unreadable.cards.size).toBe(0);
  });

  it("takes no answer while a restart is still reading what became of the thread", async () => {
    const r = rig();
    r.ask();
    await r.hang();
    const after = rig(r.den);
    after.next.state = "started";
    let release!: () => void;
    after.next.findThread = () => new Promise((res) => (release = () => res({ id: "w/feat-1" })));
    after.rows.restore();
    const id = JSON.parse(readFileSync(join(r.den, "handoff-rows.json"), "utf8")).rows[0].callId;
    for (const answers of [NO, YES]) await expect(after.rows.answer(id, answers)).rejects.toMatchObject({ code: "conflict" });
    release();
    await settle();
    expect(after.opened).toEqual([]);
    expect(after.told).toHaveLength(1);
    expect(after.told[0]).toContain("outcome=opened");
  });

  it("takes answers again when reading the thread failed after a restart", async () => {
    const r = rig();
    r.ask();
    await r.hang();
    const after = rig(r.den);
    after.next.state = () => {
      throw new Error("unreadable");
    };
    after.rows.restore();
    await settle();
    after.next.state = "none";
    const id = JSON.parse(readFileSync(join(r.den, "handoff-rows.json"), "utf8")).rows[0].callId;
    await after.rows.answer(id, NO);
    await settle();
    expect(after.told[0]).toContain("outcome=declined");
  });

  it("after a restart mid-open says the thread was made, and a no does not claim nothing was opened", async () => {
    const r = rig();
    r.ask();
    await r.hang();
    const after = rig(r.den);
    after.next.state = "exists";
    after.rows.restore();
    expect(after.meta().error).toBe(
      "The wolf restarted after the thread was made but before it got its first message. Answer again to send it to that same thread.",
    );
    await after.rows.answer(after.callId(), NO);
    await settle();
    expect(after.told[0]).toContain(
      `The owner declined the hand-off of ${ID}. Its thread exists but has not received this hand-off message; this answer sends nothing.`,
    );
    expect(after.told[0]).not.toContain("Nothing was opened");
  });

  it("says the thread was made when only its first message failed", async () => {
    const r = rig();
    r.ask();
    r.next.open = () => {
      r.next.state = "exists";
      return Promise.reject(new Error("engine busy"));
    };
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.meta().error).toBe(
      "The thread was made, but it did not get its first message. Answer again to send it to that same thread, or check the wolf's log if it keeps failing.",
    );
  });

  /** What the thread shows: an earlier hand-off (its opening words), this exact message, or neither. */
  const earlier = (needle: string) => (needle.endsWith("from home.") ? "started" : "exists");

  it.each([
    [
      "an earlier hand-off",
      earlier,
      "The thread has an earlier hand-off, but not this message. Answer again to send it, or check the wolf's log if it keeps failing.",
    ],
    [
      "this same message from before",
      () => "started" as const,
      "The thread already has this message from before. It is not known whether this try sent it again. Answer again to send it once more, or Cancel to leave it as it is.",
    ],
    [
      "only an existing thread",
      () => "exists" as const,
      "The thread already existed and has not received this message. Answer again to send it, or check the wolf's log if it keeps failing.",
    ],
    ["nothing readable", () => "unknown" as const, "It is not known whether the thread received this message. Check the thread before you answer again."],
  ])("says what is true when a retry fails and there is %s", async (_name, state, error) => {
    const r = rig();
    r.ask();
    r.next.state = state;
    r.next.open = () => Promise.reject(new Error("engine busy"));
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.meta().error).toBe(error);
  });

  it.each([
    ["the auto-ship setting", { autoship: true }, "Tasks ship without a card"],
    ["the title", { title: "Plan it twice" }, "Branch from the home branch"],
  ])("opens nothing on a yes when %s changed since it was shown, and asks again", async (_name, change, shown) => {
    const r = rig();
    r.ask();
    Object.assign(r.next, change);
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.opened).toEqual([]);
    expect(r.meta().error).toBe("This changed since you were asked, so nothing was opened. Check it and answer again.");
    expect(r.meta().text).toContain(shown);
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.opened).toEqual([ID]);
  });

  it("closes on a yes for a feature that has since finished, and tells home why", async () => {
    const r = rig();
    r.ask();
    r.next.finished = true;
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.opened).toEqual([]);
    expect(r.cards.size).toBe(0);
    expect(r.told[0]).toContain(`${ID} was not handed off: it is finished.`);
    expect(r.told[0]).toMatch(/outcome=dropped\]$/);
  });

  it("closes for good when the feature's thread is closed, instead of offering a retry", async () => {
    const r = rig();
    r.ask();
    r.next.open = () => Promise.reject(new HttpError("thread_closed", "This feature has graduated."));
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.cards.size).toBe(0);
    expect(r.told[0]).toContain(`${ID} was not handed off: its thread is closed.`);
    expect(r.told[0]).not.toContain("Answer again");
  });

  it("is not raised again when something throws after the thread opened", async () => {
    const r = rig();
    r.ask();
    r.next.close = () => {
      throw new Error("observer failed");
    };
    await r.rows.answer(r.callId(), YES);
    await settle();
    expect(r.cards.size).toBe(0);
    expect(r.told).toHaveLength(1);
  });

  it("frees a row whose open hangs, never opens twice, and finishes a late success", async () => {
    const r = rig(tempDen(), { openTimeoutMs: 20 });
    r.ask();
    let release!: () => void;
    let calls = 0;
    r.next.open = () => (calls++, new Promise<void>((res) => (release = res)));
    await r.rows.answer(r.callId(), YES);
    await new Promise((res) => setTimeout(res, 60));
    expect(r.meta().state).toBeUndefined();
    expect(r.meta().error).toBe("Opening the thread is taking longer than expected. It may still finish; you will be told if it does.");
    await expect(r.rows.answer(r.callId(), NO)).rejects.toMatchObject({ code: "conflict" });
    await r.rows.answer(r.callId(), YES);
    release();
    await settle();
    expect(calls).toBe(1);
    expect(r.cards.size).toBe(0);
    expect(r.told).toHaveLength(1);
  });

  it("retries a notice home could not take, without a restart", async () => {
    const r = rig(tempDen(), { retryMs: 10 });
    r.ask();
    r.next.submit = lost(r);
    await r.rows.answer(r.callId(), NO);
    await settle();
    expect(r.told).toEqual([]);
    r.next.submit = undefined;
    await new Promise((res) => setTimeout(res, 100));
    expect(r.told).toHaveLength(1);
    r.rows.close();
  });

  it("does not tell home twice when the wolf died after home took the notice", async () => {
    const r = rig();
    r.ask();
    r.next.submit = () => new Promise<void>(() => {});
    await r.rows.answer(r.callId(), NO);
    const after = rig(r.den);
    after.told.push(...r.told);
    after.rows.restore();
    await settle();
    expect(after.told).toHaveLength(1);
  });

  it("tells home of a no after a restart when it could not before, and only once", async () => {
    const r = rig();
    r.ask();
    r.next.submit = lost(r);
    await r.rows.answer(r.callId(), NO);
    await settle();
    r.rows.close();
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
