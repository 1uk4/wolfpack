/** The sending side's bookkeeping under failures: the row file, and a decision the hub sends twice. */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { V1Api } from "@wolfpack/client";
import { createMessageRows } from "./message-rows.js";
import { createWolfInbox } from "./wolf-inbox.js";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDen = () => {
  const den = mkdtempSync(join(tmpdir(), "wolf-rows-"));
  dirs.push(den);
  return den;
};
const rowFile = (den: string) => join(den, "wolf-message-rows.json");
const settle = () => new Promise((r) => setTimeout(r, 10));

/** beta's sending side with a home thread and a hub that record what reaches them. */
function rig(
  den = tempDen(),
  post = async () => ({ message: { id: "msg-1" } }),
  fails: { raise?: (callId: string) => boolean; submit?: (text: string) => Promise<void> } = {},
) {
  const errors: unknown[] = [];
  const raised: string[] = [];
  const notices: string[] = [];
  const api = { messages: { post, promote: async () => ({}) } } as unknown as V1Api;
  const rows = createMessageRows({
    den,
    wolf: "beta",
    hub: () => api,
    home: () => ({
      raiseClassifierCard: (callId) => {
        if (fails.raise?.(callId)) throw new Error("cannot raise");
        raised.push(callId);
      },
      closeClassifierCard: () => {},
      hasUserMessage: () => false,
      submit: async (text) => {
        if (fails.submit) return fails.submit(text);
        notices.push(text);
      },
    }),
    onError: (e) => errors.push(e),
    retryMs: 5,
  });
  return { den, rows, errors, raised, notices };
}
/** A directory where the temp file goes: every write of the row file fails. */
const unwritable = (den: string) => mkdirSync(`${rowFile(den)}.tmp`);

describe("the row file", () => {
  it("is readable by its owner only", async () => {
    const r = rig();
    await r.rows.send("alpha", "hi");
    expect(statSync(rowFile(r.den)).mode & 0o777).toBe(0o600);
  });

  it("is readable by its owner only even over a leftover temp file", async () => {
    const r = rig();
    writeFileSync(`${rowFile(r.den)}.tmp`, "");
    chmodSync(`${rowFile(r.den)}.tmp`, 0o644);
    await r.rows.send("alpha", "hi");
    expect(statSync(rowFile(r.den)).mode & 0o777).toBe(0o600);
  });

  it("raises the row and reports the error when it cannot be written after the hub took the message", async () => {
    const r = rig();
    unwritable(r.den);
    await expect(r.rows.send("alpha", "hi")).resolves.toMatchObject({ id: "msg-1" });
    expect(r.raised).toEqual(["wolf-message-msg-1"]);
    expect(r.errors).toHaveLength(1);
  });

  it("still tells the sender of a decline when it cannot be written", async () => {
    const r = rig();
    await r.rows.send("alpha", "hi");
    unwritable(r.den);
    r.rows.decided({ id: "msg-1", decision: "declined" });
    await settle();
    expect(r.notices).toEqual([
      "The owner declined your message to wolf alpha (msg-1). It was not delivered.\nThe message was:\nhi\n\n[wolf-declined id=msg-1]",
    ]);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it.each([
    ["not JSON", "{oops"],
    ["rows that are not a list", '{"rows":{}}'],
  ])("is set aside and reported when it holds %s", async (_name, content) => {
    const den = tempDen();
    writeFileSync(rowFile(den), content);
    const r = rig(den);
    expect(r.errors).toHaveLength(1);
    await r.rows.send("alpha", "hi");
    const aside = readdirSync(den).filter((f) => f.startsWith("wolf-message-rows.json.bad"));
    expect(aside.map((f) => readFileSync(join(den, f), "utf8"))).toEqual([content]);
  });

  it("keeps the good rows of a file with a broken one, also over the next restart", () => {
    const den = tempDen();
    writeFileSync(rowFile(den), JSON.stringify({ rows: [null, { id: "msg-2", to: "alpha", text: "kept" }, { id: 3 }] }));
    const r = rig(den);
    r.rows.restore();
    expect(r.raised).toEqual(["wolf-message-msg-2"]);
    expect(r.errors).toHaveLength(1);
    const next = rig(den);
    next.rows.restore();
    expect(next.raised).toEqual(["wolf-message-msg-2"]);
    expect(next.errors).toEqual([]);
  });
});

describe("a decision that arrives twice", () => {
  it("tells the sender of a decline once", async () => {
    const r = rig();
    await r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-1", decision: "declined" });
    r.rows.decided({ id: "msg-1", decision: "declined" });
    await settle();
    expect(r.notices).toHaveLength(1);
  });

  it("is left for the hub to send again when handling it failed", async () => {
    let fail = true;
    const seen: string[] = [];
    const inbox = createWolfInbox({ den: tempDen(), submitHome: async () => {}, onError: () => {} });
    inbox.onDecided((d) => {
      if (fail) throw new Error("not now");
      seen.push(d.id);
    });
    await expect(inbox.decided({ id: "msg-1", decision: "declined" })).rejects.toThrow("not now");
    fail = false;
    expect(await inbox.decided({ id: "msg-1", decision: "declined" })).toEqual({ status: "accepted" });
    expect(await inbox.decided({ id: "msg-1", decision: "declined" })).toEqual({ status: "already" });
    expect(seen).toEqual(["msg-1"]);
  });
});

describe("a decline that arrives before the post returns", () => {
  /** A rig whose post hangs until released. */
  const slow = () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const r = rig(tempDen(), async () => {
      await held;
      return { message: { id: "msg-1" } };
    });
    return { ...r, release };
  };

  it("is told to the sender once, as the tool's result", async () => {
    const r = slow();
    const sent = r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-1", decision: "declined", reason: "not today" });
    r.release();
    await expect(sent).resolves.toEqual({ id: "msg-1", decided: "declined", reason: "not today" });
    await settle();
    expect(r.notices).toEqual([]);
  });

  it("is still told when it was for another message than the one posted", async () => {
    const r = slow();
    const sent = r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-0", decision: "declined" });
    r.release();
    await sent;
    await settle();
    expect(r.notices).toEqual(["The owner declined your message (msg-0). It was not delivered.\n\n[wolf-declined id=msg-0]"]);
  });
});

describe("a decline while the same text is being sent again", () => {
  it.each(["declined", "sent"] as const)("raises no new row for a message just %s", async (decision) => {
    let release: (() => void) | undefined;
    let hold = false;
    const r = rig(tempDen(), async () => {
      if (hold) await new Promise<void>((res) => (release = res));
      return { message: { id: "msg-1" } };
    });
    await r.rows.send("alpha", "hi");
    hold = true;
    const again = r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-1", decision });
    await settle();
    release!();
    await expect(again).resolves.toEqual({ id: "msg-1", decided: decision });
    await settle();
    expect(r.raised).toEqual(["wolf-message-msg-1"]);
    expect(r.notices).toHaveLength(decision === "declined" ? 1 : 0);
  });
});

describe("a decision between two posts of the same text", () => {
  it.each(["declined", "sent"] as const)("is the answer to both, and raises no row (%s)", async (decision) => {
    const release: (() => void)[] = [];
    const r = rig(tempDen(), async () => {
      await new Promise<void>((res) => release.push(res));
      return { message: { id: "msg-1" } };
    });
    const first = r.rows.send("alpha", "hi");
    const second = r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-1", decision });
    release[0]!();
    await expect(first).resolves.toEqual({ id: "msg-1", decided: decision });
    release[1]!();
    await expect(second).resolves.toEqual({ id: "msg-1", decided: decision });
    await settle();
    expect(r.raised).toEqual([]);
    expect(r.notices).toEqual([]);
  });
});

describe("a post that fails after an early decline", () => {
  it.each(["the hub refused", "The operation timed out"])("tells the decline and keeps nothing (%s)", async (why) => {
    let fail = true;
    let reject!: () => void;
    const r = rig(tempDen(), async () => {
      if (fail) await new Promise<void>((_, rej) => (reject = () => rej(new Error(why))));
      return { message: { id: "msg-1" } };
    });
    const sent = r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-1", decision: "declined" });
    reject();
    await expect(sent).rejects.toThrow(why);
    await settle();
    expect(r.notices).toEqual(["The owner declined your message (msg-1). It was not delivered.\n\n[wolf-declined id=msg-1]"]);
    fail = false;
    await expect(r.rows.send("alpha", "hi")).resolves.toEqual({ id: "msg-1" });
    expect(r.raised).toEqual(["wolf-message-msg-1"]);
  });
});

describe("promote", () => {
  it("refuses an id that has no unanswered row", async () => {
    await expect(rig().rows.promote("msg-9")).rejects.toThrow("no unanswered message msg-9");
  });
});

describe("a home thread that fails", () => {
  it("one row that cannot be raised at restart does not stop the others", () => {
    const den = tempDen();
    writeFileSync(
      rowFile(den),
      JSON.stringify({
        rows: [
          { id: "msg-1", to: "alpha", text: "one" },
          { id: "msg-2", to: "alpha", text: "two" },
        ],
      }),
    );
    const r = rig(den, undefined, { raise: (callId) => callId === "wolf-message-msg-1" });
    r.rows.restore();
    expect(r.raised).toEqual(["wolf-message-msg-2"]);
    expect(r.errors).toHaveLength(1);
  });

  it("is given a decline notice again when it did not take it", async () => {
    let failures = 2;
    const notices: string[] = [];
    const r = rig(tempDen(), undefined, {
      submit: async (text) => {
        if (failures-- > 0) throw new Error("not now");
        notices.push(text);
      },
    });
    await r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-1", decision: "declined" });
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    r.rows.close();
  });

  it("is not told a second time by a retry still pending when a repeated decision got through", async () => {
    vi.useFakeTimers();
    let failures = 1;
    const notices: string[] = [];
    const taken: (() => void)[] = [];
    // The thread queues the notice: it takes it later, and it is not in its history until then.
    const r = rig(tempDen(), undefined, {
      submit: (text) => {
        if (failures-- > 0) return Promise.reject(new Error("not now"));
        notices.push(text);
        return new Promise<void>((res) => taken.push(res));
      },
    });
    await r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-1", decision: "declined" });
    await vi.advanceTimersByTimeAsync(0); // failed: a retry is pending
    r.rows.decided({ id: "msg-1", decision: "declined" });
    taken[0]!();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notices).toHaveLength(1);
  });

  it.each(["a retry is pending", "the notice is on its way"])("is not tried again after close while %s", async (when) => {
    vi.useFakeTimers();
    let tries = 0;
    let fail!: () => void;
    const r = rig(tempDen(), undefined, {
      submit: () => {
        tries++;
        return new Promise<void>((_, rej) => (fail = () => rej(new Error("not now"))));
      },
    });
    await r.rows.send("alpha", "hi");
    r.rows.decided({ id: "msg-1", decision: "declined" });
    if (when === "a retry is pending") {
      fail();
      await vi.advanceTimersByTimeAsync(0);
      r.rows.close();
    } else {
      r.rows.close();
      fail();
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tries).toBe(1);
  });
});
