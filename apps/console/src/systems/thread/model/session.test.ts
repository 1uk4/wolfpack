/** Seam: src/systems/thread/model/session (ThreadSession): sends, echoes, status and paging against a fake ThreadApi. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ThreadSession } from "./session.ts";

const at = "2026-12-03T09:00:00.000Z";
const msg = (id: string, role: "user" | "assistant", text: string) => ({ id, role, text, at });
const detail = (messages: ReturnType<typeof msg>[], extra: Record<string, unknown> = {}) =>
  ({ id: "howler/f1", wolf: "howler", kind: "feature", title: "F", messages, busy: false, lastEventId: 4, ...extra }) as never;
const ev = (id: number, rest: Record<string, unknown>) => ({ id, threadId: "howler/f1", at, actor: { kind: "wolf" }, ...rest }) as never;

interface Fake {
  api: never;
  gets: { limit?: number; before?: string }[];
  submits: { input: string; whenBusy: string }[];
  getResult: (o: { limit?: number; before?: string }) => unknown;
  submit: (b: { input: string; whenBusy: string }) => Promise<unknown>;
  abort: () => Promise<void>;
  withdraws: string[];
  withdraw: (messageId: string) => Promise<void>;
  answers: { callId: string; answers: unknown }[];
  skips: string[];
  answer: (callId: string) => Promise<unknown>;
  skip: (callId: string) => Promise<unknown>;
}
function fake(): Fake {
  const f: Fake = {
    gets: [],
    submits: [],
    getResult: () => detail([]),
    submit: async () => ({ messageId: "m-ack", disposition: "started" }),
    abort: async () => {},
    withdraws: [],
    withdraw: async () => {},
    answers: [],
    skips: [],
    answer: async () => ({ messageId: "m-card", disposition: "started" }),
    skip: async () => ({ messageId: "m-card", disposition: "started" }),
    api: null as never,
  };
  f.api = {
    snapshotFirst: true,
    getThread: async (_id: string, o: { limit?: number; before?: string } = {}) => {
      f.gets.push(o);
      return f.getResult(o);
    },
    submit: async (_id: string, b: { input: string; whenBusy: string }) => {
      f.submits.push(b);
      return f.submit(b);
    },
    abort: () => f.abort(),
    withdraw: async (_id: string, messageId: string) => {
      f.withdraws.push(messageId);
      return f.withdraw(messageId);
    },
    answerCard: async (_id: string, callId: string, answers: unknown) => {
      f.answers.push({ callId, answers });
      return f.answer(callId);
    },
    skipCard: async (_id: string, callId: string) => {
      f.skips.push(callId);
      return f.skip(callId);
    },
  } as never;
  return f;
}
const session = (f: Fake, extra: Record<string, unknown> = {}) => new ThreadSession({ api: f.api, id: "howler/f1", ...extra });
const texts = (s: ThreadSession) => s.getSnapshot().messages.map((m) => `${m.role}:${m.parts.map((p) => p.text ?? "").join("")}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("ThreadSession stream failure", () => {
  it("leaves the transcript error line empty when the stream drops: the connection badge says it, not a raw TypeError", () => {
    const s = session(fake());
    s.applyDetail(detail([msg("m1", "user", "hi")]));
    s.fail(new TypeError("Failed to fetch"));
    assert.equal(s.getSnapshot().error, null);
    assert.equal((s.getSnapshot().loadError as Error).message, "Failed to fetch");
  });

  it("still submits a message after the stream failed (a pack with no hub has no stream to wait for)", async () => {
    const f = fake();
    const s = session(f);
    s.fail(new Error("400"));
    await s.send({ text: "hello" });
    assert.deepEqual(f.submits, [{ input: "hello", whenBusy: "reject" }]);
  });
});

describe("ThreadSession echoes", () => {
  it("shows an echo at once and drops it when the server copy with the acked id arrives", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(detail([msg("m1", "user", "hi")]));
    const sent = s.send({ text: "next" });
    assert.deepEqual(texts(s), ["user:hi"]); // unacked: a queued row above the bar, not a bubble
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((q) => q.text),
      ["next"],
    );
    await sent;
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([msg("m1", "user", "hi"), msg("m-ack", "user", "next")]) }));
    assert.deepEqual(texts(s), ["user:hi", "user:next"]);
    assert.equal(s.getSnapshot().messages[1]!.id, "m-ack");
  });

  it("shows one block when the server copy carries the attached-image line without attachment metadata", async () => {
    const f = fake();
    let ack!: (v: unknown) => void;
    f.submit = () =>
      new Promise((r) => {
        ack = r;
      });
    const s = session(f);
    s.applyDetail(detail([]));
    const att = { id: "att1", name: "p.png", mimeType: "image/png", size: 3 };
    const sent = s.send({ text: "one row", attachments: [att] });
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([msg("m2", "user", "one row\n[Attached image: /d/p.png]")]) }));
    assert.equal(s.getSnapshot().messages.filter((m) => m.role === "user").length, 1);
    ack({ messageId: "m9", disposition: "started" });
    await sent;
    assert.equal(s.getSnapshot().messages.filter((m) => m.role === "user").length, 1);
  });

  it("carries a pending message's attachments onto its queued row", () => {
    const f = fake();
    f.submit = () => new Promise(() => undefined);
    const s = session(f);
    s.applyDetail(detail([]));
    const att = { id: "att1", name: "p.png", mimeType: "image/png", size: 3 };
    void s.send({ text: "", attachments: [att] });
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((r) => r.attachments),
      [[att]],
    );
  });

  it("absorbs by identical text when the record arrives before the ack, but never a message that was already in history", async () => {
    const f = fake();
    let ack!: (v: unknown) => void;
    f.submit = () =>
      new Promise((r) => {
        ack = r;
      });
    const s = session(f);
    s.applyDetail(detail([msg("m1", "user", "same")]));
    const sent = s.send({ text: "same" });
    assert.deepEqual(texts(s), ["user:same"]); // the old "same" does not absorb the echo: it waits as a row
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((q) => q.text),
      ["same"],
    );
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([msg("m1", "user", "same"), msg("m2", "user", "same")]) }));
    assert.deepEqual(texts(s), ["user:same", "user:same"]);
    ack({ messageId: "m2", disposition: "started" });
    await sent;
    assert.deepEqual(texts(s), ["user:same", "user:same"]);
  });
});

describe("ThreadSession sent message identity", () => {
  it("keeps a sent message the same object while the reply streams, and replaces it with the server's copy", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(detail([]));
    f.submit = async () => ({ messageId: "entry-7", disposition: "started" });
    await s.send({ text: "look", attachments: [{ id: "att1", name: "a.png", mime: "image/png", size: 1 } as never] });
    const sent = s.getSnapshot().messages[0];
    s.applyEvent(ev(1000, { type: "turn-start", turnId: "t" }));
    s.applyEvent(ev(1001, { type: "text-delta", turnId: "t", text: "a" }));
    s.applyEvent(ev(1002, { type: "text-delta", turnId: "t", text: "b" }));
    assert.equal(s.getSnapshot().messages.length, 2);
    assert.equal(s.getSnapshot().messages[0], sent);
    s.applyDetail(detail([msg("entry-7", "user", "look at this")]));
    assert.equal(s.getSnapshot().messages[0]!.id, "entry-7");
    assert.notEqual(s.getSnapshot().messages[0], sent);
  });
});

describe("ThreadSession mid-turn echoes (production ack shape)", () => {
  const busyThread = (s: ThreadSession) => s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([msg("entry-1", "user", "go")], { busy: true }) }));
  const snap = (s: ThreadSession, rows: ReturnType<typeof msg>[]) => s.applyEvent(ev(6, { type: "snapshot", upToId: 6, thread: detail(rows, { busy: true }) }));

  it("shows a steer once when the engine acks a numeric id and the record stores it as entry-N with a paged note in front", async () => {
    const f = fake();
    f.submit = async () => ({ messageId: "42", disposition: "steered" });
    const s = session(f);
    busyThread(s);
    await s.steer("hello");
    snap(s, [msg("entry-1", "user", "go"), msg("entry-7", "user", "<note>\nhello")]);
    assert.equal(texts(s).filter((t) => t.endsWith("hello")).length, 1);
  });

  it("shows a plain steer once with a numeric ack, during the turn and after later turns", async () => {
    const f = fake();
    f.submit = async () => ({ messageId: "42", disposition: "steered" });
    const s = session(f);
    busyThread(s);
    await s.steer("hello");
    const rows = [msg("entry-1", "user", "go"), msg("entry-7", "user", "hello")];
    snap(s, rows);
    assert.deepEqual(texts(s), ["user:go", "user:hello"]);
    f.getResult = () => detail([...rows, msg("entry-8", "assistant", "ok")]);
    s.applyEvent(ev(7, { type: "turn-end", turnId: "t1", reason: "complete" }));
    await flush();
    f.submit = async () => ({ messageId: "43", disposition: "started" });
    await s.send({ text: "again" });
    f.getResult = () => detail([...rows, msg("entry-8", "assistant", "ok"), msg("entry-9", "user", "again"), msg("entry-10", "assistant", "done")]);
    s.applyEvent(ev(8, { type: "turn-end", turnId: "t2", reason: "complete" }));
    await flush();
    assert.deepEqual(texts(s), ["user:go", "user:hello", "assistant:ok", "user:again", "assistant:done"]);
  });

  it("drops a leftover echo that matches nothing after the turn's refetch, but keeps one whose send is still pending", async () => {
    const f = fake();
    const s = session(f);
    busyThread(s);
    f.submit = async () => ({ messageId: "42", disposition: "steered" });
    await s.steer("lost");
    f.submit = () => new Promise(() => {});
    void s.steer("pending");
    f.getResult = () => detail([msg("entry-1", "user", "go"), msg("entry-8", "assistant", "ok")]);
    s.applyEvent(ev(7, { type: "turn-end", turnId: "t1", reason: "complete" }));
    await flush();
    assert.deepEqual(texts(s), ["user:go", "assistant:ok"]);
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((q) => q.text),
      ["pending"],
    );
  });
});

describe("ThreadSession queued echoes", () => {
  it("keeps a queued message through the turn-end refetch and shows it once when the next turn stores it", async () => {
    const f = fake();
    f.submit = async () => ({ messageId: "42", disposition: "queued" });
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([msg("entry-1", "user", "go")], { busy: true }) }));
    await s.steer("later");
    f.getResult = () => detail([msg("entry-1", "user", "go"), msg("entry-2", "assistant", "ok")]);
    s.applyEvent(ev(6, { type: "turn-end", turnId: "t1", reason: "complete" }));
    await flush();
    assert.deepEqual(texts(s), ["user:go", "assistant:ok"]); // still a queued row, not a bubble
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((q) => q.text),
      ["later"],
    );
    s.applyEvent(ev(7, { type: "turn-start", turnId: "t2" }));
    f.getResult = () =>
      detail([msg("entry-1", "user", "go"), msg("entry-2", "assistant", "ok"), msg("entry-3", "user", "later"), msg("entry-4", "assistant", "done")]);
    s.applyEvent(ev(8, { type: "turn-end", turnId: "t2", reason: "complete" }));
    await flush();
    assert.deepEqual(texts(s), ["user:go", "assistant:ok", "user:later", "assistant:done"]);
  });
});

describe("ThreadSession pending follow-ups", () => {
  const busy = () => {
    const f = fake();
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([msg("entry-1", "user", "go")], { busy: true }) }));
    return { f, s };
  };
  const users = (s: ReturnType<typeof session>) => texts(s).filter((t) => t.startsWith("user:"));
  const rows = (s: ReturnType<typeof session>) => s.getSnapshot().queuedRows.map((q) => q.text);
  it("keeps a queued follow-up pending across another turn-start of the running turn, until its own turn starts", async () => {
    const { f, s } = busy();
    f.submit = async () => ({ messageId: "42", disposition: "queued" });
    await s.steer("later");
    s.applyEvent(ev(6, { type: "turn-start", turnId: "turn-40" }));
    assert.deepEqual(users(s), ["user:go"]);
    assert.deepEqual(rows(s), ["later"]);
    s.applyEvent(ev(7, { type: "turn-start", turnId: "turn-42" }));
    assert.deepEqual(rows(s), []);
    assert.deepEqual(users(s), ["user:go", "user:later"]);
  });
  it("a queued ack with steer off stays a pending row, with no refetch, until its own turn starts", async () => {
    const { f, s } = busy();
    s.setSteer(false);
    f.submit = async () => ({ messageId: "42", disposition: "queued" });
    const gets = f.gets.length;
    await s.steer("x");
    assert.equal(f.submits.at(-1)!.whenBusy, "followUp");
    assert.deepEqual(rows(s), ["x"]);
    assert.deepEqual(users(s), ["user:go"]);
    assert.equal(f.gets.length, gets);
    s.applyEvent(ev(6, { type: "turn-start", turnId: "turn-40" }));
    assert.deepEqual(rows(s), ["x"]);
    s.applyEvent(ev(7, { type: "turn-start", turnId: "turn-42" }));
    assert.deepEqual(rows(s), []);
  });
  it("places a delivered queued message after the previous turn's output, and keeps it there when the server copy replaces the echo", async () => {
    const { f, s } = busy();
    s.setSteer(false);
    f.submit = async () => ({ messageId: "42", disposition: "queued" });
    s.applyEvent(ev(6, { type: "turn-start", turnId: "turn-40" }));
    s.applyEvent(ev(7, { type: "tool-start", turnId: "turn-40", callId: "c1", name: "bash", args: { command: "sleep 40" } }));
    s.applyEvent(ev(8, { type: "text-delta", turnId: "turn-40", text: "slept" }));
    await s.steer("x");
    f.getResult = () => detail([msg("entry-1", "user", "go"), msg("entry-2", "assistant", "slept")]);
    s.applyEvent(ev(9, { type: "turn-end", turnId: "turn-40", reason: "complete" }));
    s.applyEvent(ev(10, { type: "turn-start", turnId: "turn-42" }));
    await flush();
    assert.deepEqual(texts(s), ["user:go", "assistant:slept", "user:x", "assistant:"]); // the empty live turn trails
    f.getResult = () =>
      detail([msg("entry-1", "user", "go"), msg("entry-2", "assistant", "slept"), msg("entry-3", "user", "x"), msg("entry-4", "assistant", "done")]);
    await s.reload();
    assert.deepEqual(texts(s), ["user:go", "assistant:slept", "user:x", "assistant:done"]);
  });
  it("keeps a delivered queued message after the previous turn's output while the turn-end refetch is still pending", async () => {
    const { f, s } = busy();
    s.setSteer(false);
    f.submit = async () => ({ messageId: "42", disposition: "queued" });
    s.applyEvent(ev(6, { type: "turn-start", turnId: "turn-40" }));
    s.applyEvent(ev(7, { type: "tool-start", turnId: "turn-40", callId: "c1", name: "bash", args: { command: "sleep 40" } }));
    s.applyEvent(ev(8, { type: "text-delta", turnId: "turn-40", text: "slept" }));
    await s.steer("x");
    let release: (v: unknown) => void = () => {};
    (f.api as { getThread: unknown }).getThread = () => new Promise((r) => (release = r)); // the settle refetch has not returned
    s.applyEvent(ev(9, { type: "turn-end", turnId: "turn-40", reason: "complete" }));
    s.applyEvent(ev(10, { type: "turn-start", turnId: "turn-42" }));
    assert.deepEqual(texts(s).slice(0, 4), ["user:go", "assistant:slept", "user:x", "assistant:"]);
    release(detail([msg("entry-1", "user", "go"), msg("entry-2", "assistant", "slept"), msg("entry-3", "user", "x")]));
    await flush();
    assert.deepEqual(texts(s).slice(0, 3), ["user:go", "assistant:slept", "user:x"]);
  });
  it("keeps a held message pending", async () => {
    const { f, s } = busy();
    f.submit = async () => ({ messageId: "h-1", disposition: "held" });
    await s.steer("held one");
    s.applyEvent(ev(6, { type: "turn-start", turnId: "turn-50" }));
    assert.deepEqual(users(s), ["user:go"]);
    assert.deepEqual(rows(s), ["held one"]);
  });
  it("shows a steered message in the transcript at once", async () => {
    const { f, s } = busy();
    f.submit = async () => ({ messageId: "43", disposition: "steered" });
    await s.steer("now");
    assert.deepEqual(users(s), ["user:go", "user:now"]);
    assert.deepEqual(rows(s), []);
  });
});

describe("ThreadSession queued rows", () => {
  it("lists a message the wolf has not taken as a queued row (not a transcript bubble) until its turn starts", async () => {
    const f = fake();
    f.submit = async () => ({ messageId: "42", disposition: "queued" });
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([msg("entry-1", "user", "go")], { busy: true }) }));
    await s.steer("later");
    await s.steer("and this");
    const rows = s.getSnapshot().queuedRows;
    assert.deepEqual(
      rows.map((r) => [r.kind, r.text]),
      [
        ["message", "later"],
        ["message", "and this"],
      ],
    );
    assert.deepEqual(texts(s), ["user:go"]);
    s.applyEvent(ev(6, { type: "turn-start", turnId: "t2" }));
    assert.deepEqual(s.getSnapshot().queuedRows, []);
    assert.deepEqual(
      texts(s).filter((t) => t.startsWith("user:")),
      ["user:go", "user:later", "user:and this"],
    );
  });

  it("shows a message as a row while its submit is unacked and moves it to the transcript once the wolf took it", async () => {
    const f = fake();
    let ack!: (v: unknown) => void;
    f.submit = () =>
      new Promise((r) => {
        ack = r;
      });
    const s = session(f);
    s.applyDetail(detail([]));
    const sent = s.send({ text: "hello" });
    await flush();
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((r) => r.text),
      ["hello"],
    );
    assert.deepEqual(texts(s), []);
    ack({ messageId: "m1", disposition: "started" });
    await sent;
    assert.deepEqual(s.getSnapshot().queuedRows, []);
    assert.deepEqual(texts(s), ["user:hello"]);
  });

  it("shows a card answer in flight as one row naming the pages answered", async () => {
    const f = fake();
    let done!: (v: unknown) => void;
    f.answer = () =>
      new Promise((r) => {
        done = r;
      });
    const s = session(f);
    s.applyDetail(withCards(pending("c1")));
    const p = s.answerCard("c1", { a: { value: "x" }, b: { value: "y" } });
    await flush();
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((r) => [r.kind, r.pages]),
      [["answers", 2]],
    );
    done({ messageId: "m", disposition: "started" });
    await p;
    assert.deepEqual(s.getSnapshot().queuedRows, []);
  });
});

describe("ThreadSession tracked answers", () => {
  it("shows a paged questionnaire submit as an answers row until its remove function runs", () => {
    const s = session(fake());
    s.applyDetail(detail([]));
    const done = s.trackPendingAnswers("ask1", 3);
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((r) => [r.kind, r.pages]),
      [["answers", 3]],
    );
    done();
    done();
    assert.deepEqual(s.getSnapshot().queuedRows, []);
  });
});

describe("ThreadSession status", () => {
  it("goes submitted on send, stays submitted on turn-start, streams on the first delta and settles on turn-end with a refetch", async () => {
    const f = fake();
    let settled = 0;
    const s = session(f, { onTurnSettled: () => settled++ });
    s.applyDetail(detail([]));
    assert.equal(s.getSnapshot().status, "ready");
    const sent = s.send({ text: "go" });
    assert.equal(s.getSnapshot().status, "submitted");
    await sent;
    s.applyEvent(ev(5, { type: "turn-start", turnId: "t1" }));
    assert.equal(s.getSnapshot().status, "submitted");
    s.applyEvent(ev(6, { type: "text-delta", turnId: "t1", text: "ok" }));
    assert.equal(s.getSnapshot().status, "streaming");
    f.getResult = () => detail([msg("m-ack", "user", "go"), msg("a1", "assistant", "ok")]);
    s.applyEvent(ev(7, { type: "turn-end", turnId: "t1", reason: "complete" }));
    assert.equal(s.getSnapshot().status, "ready");
    await flush();
    assert.equal(settled, 1);
    assert.deepEqual(texts(s), ["user:go", "assistant:ok"]);
  });

  it("bumps contextRev on a context-changed event without refetching the record", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(detail([]));
    const before = s.getSnapshot().contextRev;
    const gets = f.gets.length;
    s.applyEvent(ev(5, { type: "context-changed", compacting: true }));
    assert.equal(s.getSnapshot().contextRev, before + 1);
    await flush();
    assert.equal(f.gets.length, gets);
  });

  it("reads the record again when a compaction or a fresh start is done, so its divider shows without a turn", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(detail([]));
    f.getResult = () => detail([msg("d", "assistant", "divider")]);
    s.applyEvent(ev(5, { type: "context-changed", compacting: false }));
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(texts(s), ["assistant:divider"]);
  });

  it("starts streaming from a busy snapshot and ignores a send while not ready", async () => {
    const f = fake();
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([], { busy: true }) }));
    assert.equal(s.getSnapshot().status, "streaming");
    await s.send({ text: "ignored" });
    assert.equal(f.submits.length, 0);
  });

  it("removes the echo, shows the raw error and returns to ready when a send fails", async () => {
    const f = fake();
    f.submit = async () => {
      throw new Error("thread closed");
    };
    const failed: string[] = [];
    const s = session(f, { onSendFailed: (t: string) => failed.push(t) });
    s.applyDetail(detail([]));
    await s.send({ text: "lost" });
    const snap = s.getSnapshot();
    assert.deepEqual(texts(s), []);
    assert.equal(snap.status, "ready");
    assert.equal(snap.error?.message, "thread closed");
    assert.deepEqual(failed, ["lost"]);
  });

  it("explains a busy refusal in plain words", async () => {
    const f = fake();
    f.submit = async () => {
      throw Object.assign(new Error("busy"), { status: 409, code: "busy" });
    };
    const s = session(f);
    s.applyDetail(detail([]));
    await s.send({ text: "x" });
    assert.equal(s.getSnapshot().error?.message, "A turn is already running — try again in a moment.");
  });

  it("shows the server's own words when chat is switched off, and does not retry it as a busy turn", async () => {
    const f = fake();
    const off = "Chat is off for the Anthropic key. Turn it on in Settings → Connections.";
    let calls = 0;
    f.submit = async () => {
      calls++;
      throw Object.assign(new Error(off), { status: 409, code: "use_off" });
    };
    const s = session(f);
    s.applyDetail(detail([]));
    await s.send({ text: "x" });
    assert.equal(s.getSnapshot().error?.message, off);
    assert.equal(s.getSnapshot().status, "ready");
    assert.equal(calls, 1);
  });
});

describe("ThreadSession provider error", () => {
  it("shows a provider failure as a readable line, not the raw JSON", () => {
    const s = session(fake());
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([]) }));
    s.applyEvent(ev(6, { type: "error", turnId: "t1", message: '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' }));
    assert.equal(s.getSnapshot().error?.message, "The provider refused the request (401): invalid x-api-key.");
  });

  it("does not end the line with two periods when the provider's message already has one", () => {
    const s = session(fake());
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([]) }));
    s.applyEvent(ev(6, { type: "error", turnId: "t1", message: '401 {"error":{"message":"Your credit balance is too low."}}' }));
    assert.equal(s.getSnapshot().error?.message, "The provider refused the request (401): Your credit balance is too low.");
  });
});

describe("ThreadSession busy fallback", () => {
  const busy = () => Object.assign(new Error("busy"), { status: 409, code: "busy" });
  it("retries once as a steer when the hub refuses a ready send as busy, with no error", async () => {
    const f = fake();
    f.submit = async (b) => {
      if (b.whenBusy === "reject") throw busy();
      return { messageId: "m-ack", disposition: "steered" };
    };
    const s = session(f);
    s.applyDetail(detail([]));
    await s.send({ text: "x" });
    assert.deepEqual(
      f.submits.map((b) => b.whenBusy),
      ["reject", "steer"],
    );
    assert.equal(s.getSnapshot().error, null);
  });
  it("surfaces a second busy refusal and does not retry a third time", async () => {
    const f = fake();
    f.submit = async () => {
      throw busy();
    };
    const s = session(f);
    s.applyDetail(detail([]));
    await s.send({ text: "x" });
    assert.equal(f.submits.length, 2);
    assert.equal(s.getSnapshot().error?.message, "A turn is already running — try again in a moment.");
  });
  it("does not retry other errors", async () => {
    const f = fake();
    f.submit = async () => {
      throw new Error("thread closed");
    };
    const s = session(f);
    s.applyDetail(detail([]));
    await s.send({ text: "x" });
    assert.equal(f.submits.length, 1);
  });
});

describe("ThreadSession steer and abort", () => {
  it("steers with whenBusy steer, trims, and ignores an empty steer", async () => {
    const f = fake();
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([], { busy: true }) }));
    await s.steer("   ");
    assert.equal(f.submits.length, 0);
    await s.steer("  left  ");
    assert.deepEqual(f.submits, [{ input: "left", whenBusy: "steer" }]);
    assert.deepEqual(texts(s), ["user:left"]);
  });

  it("removes the echo of a steer that failed", async () => {
    const f = fake();
    f.submit = async () => {
      throw new Error("nope");
    };
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([], { busy: true }) }));
    await s.steer("late");
    assert.deepEqual(texts(s), []);
  });

  it("hands the text of a failed steer back through onSendFailed, but not a queued 'will send' note", async () => {
    const f = fake();
    const failed: string[] = [];
    const s = session(f, { onSendFailed: (t: string) => failed.push(t) });
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([], { busy: true }) }));
    f.submit = async () => {
      throw new Error("nope");
    };
    await s.steer("  late  ");
    f.submit = async () => {
      throw Object.assign(new Error("Your message will send when the turn finishes."), { status: 409 });
    };
    await s.steer("queued");
    assert.deepEqual(failed, ["late"]);
  });

  it("shows a 409 'will send when the turn finishes' reply as a note, not an error, and keeps the echo", async () => {
    const f = fake();
    f.submit = async () => {
      throw Object.assign(new Error("Your message will send when the turn finishes."), { status: 409 });
    };
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([], { busy: true }) }));
    await s.steer("later");
    const snap = s.getSnapshot();
    assert.equal(snap.error, null);
    assert.equal(snap.note, "Your message will send when the turn finishes.");
    assert.deepEqual(texts(s), []);
    assert.deepEqual(
      snap.queuedRows.map((q) => q.text),
      ["later"],
    );
  });

  it("dismissing the error banner clears it without changing the status (TH-01.3)", async () => {
    const f = fake();
    f.submit = async () => {
      throw Object.assign(new Error("busy"), { status: 409, code: "busy" });
    };
    const s = session(f);
    s.applyDetail(detail([]));
    await s.send({ text: "x" });
    assert.equal(s.getSnapshot().error?.message, "A turn is already running — try again in a moment.");
    s.dismissError();
    assert.equal(s.getSnapshot().error, null);
    assert.equal(s.getSnapshot().status, "ready");
  });
  it("keeps the status when an abort fails, silently", async () => {
    const f = fake();
    f.abort = async () => {
      throw new Error("gone");
    };
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([], { busy: true }) }));
    await s.abort();
    assert.equal(s.getSnapshot().status, "streaming");
    assert.equal(s.getSnapshot().error, null);
  });
});

describe("ThreadSession paging", () => {
  const newest = () => detail([msg("m3", "user", "c"), msg("m4", "assistant", "d")], { hasMore: true, cursor: "m3" });

  it("prepends an older page by the first loaded id, dedupes and counts the earlier messages", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(newest());
    f.getResult = () => detail([msg("m1", "user", "a"), msg("m2", "assistant", "b"), msg("m3", "user", "c")], { hasMore: false });
    const added = await s.loadEarlier(2);
    assert.equal(added, 2);
    assert.deepEqual(f.gets, [{ limit: 2, before: "m3" }]);
    const snap = s.getSnapshot();
    assert.deepEqual(texts(s), ["user:a", "assistant:b", "user:c", "assistant:d"]);
    assert.equal(snap.earlierCount, 2);
    assert.equal(snap.hasMore, false);
    assert.equal(await s.loadEarlier(), 0); // nothing more
  });

  it("ignores a second load while one runs", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(newest());
    let release!: () => void;
    f.getResult = () =>
      new Promise<unknown>((r) => {
        release = () => r(detail([msg("m2", "assistant", "b")], { hasMore: true }));
      });
    const first = s.loadEarlier();
    assert.equal(s.getSnapshot().loadingEarlier, true);
    assert.equal(await s.loadEarlier(), 0);
    await flush();
    release();
    assert.equal(await first, 1);
    assert.equal(f.gets.length, 1);
  });

  it("changes nothing and stays quiet when the load finishes after dispose", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(newest());
    let release!: () => void;
    f.getResult = () =>
      new Promise<unknown>((r) => {
        release = () => r(detail([msg("m2", "assistant", "b")]));
      });
    let notes = 0;
    const p = s.loadEarlier();
    s.subscribe(() => notes++);
    s.setDisposed(true);
    release();
    assert.equal(await p, 0);
    assert.equal(notes, 0);
    assert.deepEqual(texts(s), ["user:c", "assistant:d"]);
  });

  it("keeps the loaded prefix when a later snapshot joins it", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(newest());
    f.getResult = () => detail([msg("m1", "user", "a"), msg("m2", "assistant", "b")], { hasMore: false });
    await s.loadEarlier();
    s.applyEvent(ev(9, { type: "snapshot", upToId: 9, thread: detail([msg("m4", "assistant", "d"), msg("m5", "user", "e")], { hasMore: true }) }));
    // m4 is loaded: the record joins, so the prefix (a, b, c) stays
    assert.deepEqual(texts(s), ["user:a", "assistant:b", "user:c", "assistant:d", "user:e"]);
  });

  it("drops the stale prefix and reopens hasMore when the record has a gap", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(newest());
    f.getResult = () => detail([msg("m1", "user", "a"), msg("m2", "assistant", "b")], { hasMore: false });
    await s.loadEarlier();
    s.applyEvent(ev(9, { type: "snapshot", upToId: 9, thread: detail([msg("m8", "user", "x"), msg("m9", "assistant", "y")]) }));
    const snap = s.getSnapshot();
    assert.deepEqual(texts(s), ["user:x", "assistant:y"]);
    assert.equal(snap.hasMore, true);
    assert.equal(snap.earlierCount, 0);
  });
});

const pending = (callId: string, extra: Record<string, unknown> = {}) =>
  ({ callId, threadId: "howler/f1", raisedAt: at, card: { tool: "ask", fields: [{ id: "q", kind: "free-text", question: "Why?" }] }, ...extra }) as never;
const withCards = (...cards: unknown[]) => detail([msg("m1", "user", "hi")], { pendingCards: cards });
const callIds = (s: ThreadSession) => s.getSnapshot().cards.map((c) => c.callId);
const cardOf = (s: ThreadSession, id: string) => s.getSnapshot().cards.find((c) => c.callId === id)!;

describe("ThreadSession cards", () => {
  it("a task_graduate pick is the owner's approval: the picked ids go to approveGraduations once the answer is sent", async () => {
    const f = fake();
    const calls: string[][] = [];
    (f.api as unknown as { approveGraduations: (ids: string[]) => Promise<void> }).approveGraduations = async (ids) => {
      calls.push(ids);
    };
    const s = session(f);
    s.applyDetail(
      withCards(
        pending("g1", {
          card: { tool: "task_graduate", meta: { wolf: "howler" }, fields: [{ id: "picked", kind: "multi", options: [{ value: "work-x-a" }] }] },
        }),
        pending("c2"),
      ),
    );
    await s.answerCard("g1", { picked: { value: ["work-x-a"] } });
    await s.answerCard("c2", { q: { value: "x" } });
    assert.deepEqual(calls, [["work-x-a"]]);
  });

  describe("graduation approval polls", () => {
    const card = {
      tool: "task_graduate",
      meta: { wolf: "howler" },
      fields: [{ id: "picked", kind: "multi", options: [{ value: "work-x-a" }, { value: "work-x-b" }] }],
    };
    const grad = pending("g1", { card });
    const picks = (...value: string[]) => ({ picked: { value } });
    function polls() {
      const f = fake();
      const started: { ids: string[]; signal: AbortSignal; finish: () => void }[] = [];
      (f.api as unknown as { approveGraduations: (ids: string[], wolf: string, raisedAt: string, signal: AbortSignal) => Promise<void> }).approveGraduations = (
        ids,
        _wolf,
        _raisedAt,
        signal,
      ) => new Promise<void>((finish) => started.push({ ids, signal, finish }));
      f.answer = async () => ({ disposition: "queued" });
      const s = session(f);
      s.applyDetail(withCards(grad, pending("c2")));
      return { s, f, started };
    }

    it("does not start again for the same picks while the poll runs, and does once it has ended", async () => {
      const { s, started } = polls();
      await s.answerCard("g1", picks("work-x-a"));
      await s.answerCard("g1", picks("work-x-a"));
      assert.equal(started.length, 1);
      started[0]!.finish();
      await Promise.resolve();
      await s.answerCard("g1", picks("work-x-a"));
      assert.equal(started.length, 2);
    });

    it("a changed answer replaces the poll and a skip cancels it", async () => {
      const { s, started } = polls();
      await s.answerCard("g1", picks("work-x-a"));
      await s.answerCard("g1", picks("work-x-b"));
      assert.deepEqual(
        started.map((p) => [p.ids, p.signal.aborted]),
        [
          [["work-x-a"], true],
          [["work-x-b"], false],
        ],
      );
      await s.skipCard("g1");
      assert.equal(started[1]!.signal.aborted, true);
      assert.equal(started.length, 2);
    });

    it("a held answer the wolf supersedes cancels its poll", async () => {
      const { s, started } = polls();
      await s.answerCard("g1", picks("work-x-a"));
      s.applyEvent(ev(7, { type: "card-settled", callId: "g1", outcome: "dismissed", closed: "superseded" }));
      assert.equal(started[0]!.signal.aborted, true);
    });

    const record = (closed: "superseded" | "answered" | "skipped") =>
      detail([{ ...msg("m1", "assistant", ""), tools: [{ callId: "g1", name: "task_graduate", card, closed }] } as never]);

    it("a snapshot or a read that shows the card superseded cancels its poll", async () => {
      for (const deliver of [
        (s: ThreadSession) => s.applyEvent(ev(7, { type: "snapshot", thread: record("superseded") })),
        (s: ThreadSession) => s.applyDetail(record("superseded")),
      ]) {
        const { s, started } = polls();
        await s.answerCard("g1", picks("work-x-a"));
        deliver(s);
        assert.equal(started[0]!.signal.aborted, true);
      }
    });

    it("an answered card keeps polling", async () => {
      const { s, started } = polls();
      await s.answerCard("g1", picks("work-x-a"));
      s.applyDetail(record("answered"));
      s.applyEvent(ev(7, { type: "snapshot", thread: record("answered") }));
      assert.equal(started[0]!.signal.aborted, false);
    });

    it("the read after a turn ends cancels a superseded card's poll", async () => {
      const { s, f, started } = polls();
      await s.answerCard("g1", picks("work-x-a"));
      f.getResult = () => record("superseded");
      s.applyEvent(ev(7, { type: "turn-end", turnId: "t1" }));
      await flush();
      assert.equal(started[0]!.signal.aborted, true);
    });

    it("a record that shows the card skipped cancels its poll", async () => {
      const { s, started } = polls();
      await s.answerCard("g1", picks("work-x-a"));
      s.applyDetail(record("skipped"));
      assert.equal(started[0]!.signal.aborted, true);
    });

    it("a live dismissal cancels the poll of a card no longer in view", async () => {
      const { s, started } = polls();
      await s.answerCard("g1", picks("work-x-a"));
      s.applyDetail(withCards(pending("c2")));
      s.applyEvent(ev(7, { type: "card-settled", callId: "g1", outcome: "dismissed" }));
      assert.equal(started[0]!.signal.aborted, true);
    });

    it("never sends an id the card did not offer", async () => {
      const { s, started } = polls();
      await s.answerCard("g1", picks("work-x-a", "work-x-z"));
      assert.deepEqual(started[0]!.ids, ["work-x-a"]);
    });
  });

  it("a started answer takes the card out of the stack", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(withCards(pending("c1")));
    await s.answerCard("c1", { q: { value: "because" } });
    assert.deepEqual(f.answers, [{ callId: "c1", answers: { q: { value: "because" } } }]);
    assert.deepEqual(callIds(s), []);
    assert.equal(s.getSnapshot().sendPending, false);
  });

  it("closes the card as soon as the answer is sent, before the ack, and brings it back with the error when the send fails", async () => {
    const f = fake();
    let fail!: (e: Error) => void;
    f.answer = () =>
      new Promise((_r, rej) => {
        fail = rej;
      });
    const s = session(f);
    s.applyDetail(withCards(pending("c1"), pending("c2")));
    const p = s.answerCard("c1", { q: { value: "x" } });
    assert.deepEqual(callIds(s), ["c2"]);
    fail(new Error("offline"));
    await p;
    assert.deepEqual(callIds(s), ["c1", "c2"]);
    assert.ok(s.getSnapshot().error);
  });

  it("a submitted card stays closed when a refetch still lists it, and stays gone once the server settles it", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(withCards(pending("c1"), pending("c2")));
    await s.answerCard("c1", { q: { value: "x" } });
    s.applyDetail(withCards(pending("c1"), pending("c2")));
    assert.deepEqual(callIds(s), ["c2"]);
    s.applyEvent(ev(9, { type: "card-settled", callId: "c1", outcome: "answered", closed: "answered" }));
    s.applyDetail(withCards(pending("c2")));
    assert.deepEqual(callIds(s), ["c2"]);
  });

  it("a steered answer sets sendPending until turn-end", async () => {
    const f = fake();
    f.answer = async () => ({ messageId: "m", disposition: "steered" });
    const s = session(f);
    s.applyDetail(withCards(pending("c1")));
    await s.answerCard("c1", { q: { value: "x" } });
    assert.equal(s.getSnapshot().sendPending, true);
    assert.match(s.getSnapshot().note ?? "", /running turn/i);
    s.applyEvent(ev(6, { type: "turn-end", turnId: "t1" }));
    assert.equal(s.getSnapshot().sendPending, false);
  });

  it("a queued answer stays pending as a held answer; a held skip and a held answer replace each other", async () => {
    const f = fake();
    f.answer = async () => ({ messageId: "m", disposition: "queued" });
    f.skip = async () => ({ messageId: "m", disposition: "queued" });
    const s = session(f);
    s.applyDetail(withCards(pending("c1"), pending("c2")));
    await s.answerCard("c1", { q: { value: "x" } });
    assert.deepEqual(callIds(s), ["c1", "c2"]);
    assert.deepEqual(cardOf(s, "c1").heldAnswer, { q: { value: "x" } });
    await s.skipCard("c1");
    assert.equal(cardOf(s, "c1").heldSkip, true);
    assert.equal(cardOf(s, "c1").heldAnswer, undefined);
    await s.answerCard("c1", { q: { value: "y" } });
    assert.equal(cardOf(s, "c1").heldSkip, undefined);
    assert.deepEqual(cardOf(s, "c1").heldAnswer, { q: { value: "y" } });
  });

  it("ignores a second action on a card while one is in flight", async () => {
    const f = fake();
    let done!: (v: unknown) => void;
    f.answer = () =>
      new Promise((r) => {
        done = r;
      });
    const s = session(f);
    s.applyDetail(withCards(pending("c1")));
    const first = s.answerCard("c1", { q: { value: "a" } });
    await s.answerCard("c1", { q: { value: "b" } });
    await s.skipCard("c1");
    done({ messageId: "m", disposition: "started" });
    await first;
    assert.equal(f.answers.length, 1);
    assert.deepEqual(f.skips, []);
  });

  it("a 404 means the card is gone: it refetches the thread", async () => {
    const f = fake();
    f.answer = async () => {
      throw Object.assign(new Error("not found"), { status: 404 });
    };
    f.getResult = () => withCards();
    const s = session(f);
    s.applyDetail(withCards(pending("c1")));
    await s.answerCard("c1", { q: { value: "x" } });
    assert.equal(f.gets.length, 1);
    assert.deepEqual(callIds(s), []);
    assert.equal(s.getSnapshot().error, null);
  });

  it("a settled card leaves the stack, and an answered one refetches", async () => {
    const f = fake();
    f.getResult = () => withCards();
    const s = session(f);
    s.applyDetail(withCards(pending("c1"), pending("c2")));
    s.applyEvent(ev(7, { type: "card-settled", callId: "c1", outcome: "answered", closed: "answered" }));
    assert.deepEqual(callIds(s), ["c2"]);
    await wait(350);
    assert.equal(f.gets.length, 1);
  });

  it("any card outcome, an object event and an unknown event each read the thread again once, after a short pause", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(withCards(pending("c1")));
    s.applyEvent(ev(7, { type: "card-settled", callId: "c1", outcome: "dismissed", closed: "superseded" }));
    s.applyEvent(ev(8, { type: "object-upsert", turnId: "t", objectId: "o", objectType: "x", rev: 1, data: {} }));
    s.applyEvent(ev(9, { type: "future-kind" }));
    assert.equal(f.gets.length, 0);
    await wait(350);
    assert.equal(f.gets.length, 1);
  });

  it("a message event shows a steered user text once", async () => {
    const f = fake();
    const s = session(f);
    s.applyDetail(detail([msg("m1", "user", "hi")]));
    s.applyEvent(ev(7, { type: "message", message: msg("entry-9", "user", "from the phone") }));
    s.applyEvent(ev(7, { type: "message", message: msg("entry-9", "user", "from the phone") }));
    assert.deepEqual(texts(s), ["user:hi", "user:from the phone"]);
  });

  it("a superseded card settling ends a steered send-pending", async () => {
    const f = fake();
    f.answer = async () => ({ messageId: "m", disposition: "steered" });
    const s = session(f);
    s.applyDetail(withCards(pending("c1")));
    await s.answerCard("c1", { q: { value: "x" } });
    s.applyEvent(ev(8, { type: "card-settled", callId: "c1", outcome: "dismissed", closed: "superseded" }));
    assert.equal(s.getSnapshot().sendPending, false);
  });
});

describe("ThreadSession turn-state event", () => {
  it("tells the window when a turn starts and when it settles, once each, keyed by the thread id", async () => {
    const target = new EventTarget();
    const g = globalThis as { window?: unknown };
    const prev = g.window;
    g.window = target;
    const seen: { id: string; running: boolean }[] = [];
    target.addEventListener("wolfpack:turn-state", (e) => seen.push((e as CustomEvent).detail));
    try {
      const s = session(fake());
      s.applyDetail(detail([msg("m1", "user", "hi")]));
      assert.deepEqual(seen, []);
      await s.send({ text: "go" });
      assert.deepEqual(seen, [{ id: "howler/f1", running: true }]);
      s.applyEvent(ev(5, { type: "turn-start", turnId: "t1" }));
      s.applyEvent(ev(6, { type: "turn-end", turnId: "t1", reason: "complete" }));
      assert.equal(s.getSnapshot().status, "ready");
      assert.deepEqual(seen, [
        { id: "howler/f1", running: true },
        { id: "howler/f1", running: false },
      ]);
    } finally {
      g.window = prev;
    }
  });
});

describe("ThreadSession settled asks", () => {
  it("exposes a settled ask call with its card, answer and closed state, but not a pending one (TH-01.25)", () => {
    const card = { tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] };
    const m = {
      id: "m2",
      role: "assistant",
      text: "",
      at,
      tools: [
        { callId: "c1", name: "ask", card, answer: { a: { value: "Ada" } }, closed: "answered" },
        { callId: "c2", name: "ask", card },
      ],
    };
    const s = session(fake());
    s.applyDetail(detail([m as never], { pendingCards: [{ callId: "c2", threadId: "howler/f1", raisedAt: at, card }] }));
    assert.deepEqual(Object.keys(s.getSnapshot().settled), ["c1"]);
    assert.equal(s.getSnapshot().settled["c1"]!.closed, "answered");
  });

  it("settles an ask exactly as wolfd's record holds it (real ask tool card, card-answer folded on the call)", () => {
    // Captured from the harness: askResult → cardResult → messagesFromEntries with a cardAnswerEntry (packages/wolfd ask-real-shape.test.ts).
    const call = {
      callId: "c1",
      name: "ask",
      args: { pages: [] },
      textOffset: 0,
      result: "In the transcript (transcript)",
      isError: false,
      card: {
        tool: "ask",
        fields: [
          {
            id: "where",
            label: "Where do answers show?",
            description: "Pick **one**.\n\nSee the thread.",
            optional: true,
            kind: "single",
            options: [
              { label: "In the transcript", value: "transcript", tradeoff: "Where it was raised" },
              { label: "Side panel", value: "panel", tradeoff: "Out of flow" },
              { label: "Both", value: "both", tradeoff: "Duplicate" },
            ],
            allowOther: true,
          },
        ],
        steps: [{ title: "Answers in the thread", fields: ["where"] }],
        paged: true,
      },
      answer: { where: { value: "transcript" } },
      note: { text: "ok" },
      closed: "answered",
    };
    const s = session(fake());
    s.applyDetail(detail([{ id: "m2", role: "assistant", text: "", at, tools: [call] } as never]));
    const snap = s.getSnapshot();
    assert.deepEqual(Object.keys(snap.settled), ["c1"]);
    const ids = snap.messages.flatMap((m) => m.parts.map((p) => (p as { toolCallId?: string }).toolCallId));
    assert.ok(ids.includes("c1"));
  });
});

describe("ThreadSession withdraw", () => {
  async function queuedRig() {
    const f = fake();
    f.submit = async () => ({ messageId: "42", disposition: "queued" });
    const s = session(f);
    s.applyEvent(ev(5, { type: "snapshot", upToId: 5, thread: detail([msg("entry-1", "user", "go")], { busy: true }) }));
    await s.steer("later");
    return { f, s, id: s.getSnapshot().queuedRows[0]!.id };
  }

  it("removes a queued row at once and withdraws its submission on the wolf", async () => {
    const { f, s, id } = await queuedRig();
    const p = s.withdraw(id);
    assert.deepEqual(s.getSnapshot().queuedRows, []); // optimistic: gone before the wolf answers
    await p;
    assert.deepEqual(f.withdraws, ["42"]);
    assert.deepEqual(s.getSnapshot().queuedRows, []);
  });

  it("brings the row back with an error when the withdraw fails", async () => {
    const { f, s, id } = await queuedRig();
    f.withdraw = async () => {
      throw new Error("hub down");
    };
    await s.withdraw(id);
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((r) => r.text),
      ["later"],
    );
    assert.equal(s.getSnapshot().error?.message, "hub down");
  });

  it("keeps the row gone on a 409: the wolf already took it", async () => {
    const { f, s, id } = await queuedRig();
    f.withdraw = async () => {
      throw Object.assign(new Error("already taken"), { status: 409, code: "conflict" });
    };
    await s.withdraw(id);
    assert.deepEqual(s.getSnapshot().queuedRows, []);
    assert.equal(s.getSnapshot().error, null);
  });

  it("reports what the edit may put back: the text on success, taken on 409, gone on 404, failed otherwise", async () => {
    const ok = await queuedRig();
    assert.deepEqual(await ok.s.withdraw(ok.id), { outcome: "withdrawn", text: "later" });
    const taken = await queuedRig();
    taken.f.withdraw = async () => {
      throw Object.assign(new Error("already taken"), { status: 409, code: "conflict" });
    };
    assert.deepEqual(await taken.s.withdraw(taken.id), { outcome: "taken" });
    const gone = await queuedRig();
    gone.f.withdraw = async () => {
      throw Object.assign(new Error("unknown"), { status: 404, code: "not_found" });
    };
    assert.deepEqual(await gone.s.withdraw(gone.id), { outcome: "taken" });
    const bad = await queuedRig();
    bad.f.withdraw = async () => {
      throw new Error("hub down");
    };
    assert.deepEqual(await bad.s.withdraw(bad.id), { outcome: "failed" });
  });

  it("keeps the row gone on a 404: the submission is unknown to the wolf", async () => {
    const { f, s, id } = await queuedRig();
    f.withdraw = async () => {
      throw Object.assign(new Error("unknown"), { status: 404, code: "not_found" });
    };
    await s.withdraw(id);
    assert.deepEqual(s.getSnapshot().queuedRows, []);
    assert.equal(s.getSnapshot().error, null);
  });

  it("does not restore a failed withdraw when its turn started meanwhile", async () => {
    const { f, s, id } = await queuedRig();
    f.withdraw = async () => {
      s.applyEvent(ev(6, { type: "turn-start", turnId: "t2" } as never));
      throw new Error("hub down");
    };
    await s.withdraw(id);
    assert.deepEqual(s.getSnapshot().queuedRows, []);
  });

  it("restores a failed withdraw in submit order after rows sent meanwhile", async () => {
    const { f, s, id } = await queuedRig();
    f.withdraw = async () => {
      await s.steer("newer");
      throw new Error("hub down");
    };
    await s.withdraw(id);
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((r) => r.text),
      ["later", "newer"],
    );
  });
});

describe("ThreadSession steer setting", () => {
  it("with steer off a message sent while busy goes as followUp and queues in submit order", async () => {
    const f = fake();
    let n = 1;
    f.submit = async () => ({ messageId: `q${n++}`, disposition: "queued" });
    const s = session(f);
    s.setSteer(false);
    await s.steer("one");
    await s.steer("two");
    assert.deepEqual(
      f.submits.map((x) => `${x.whenBusy}:${x.input}`),
      ["followUp:one", "followUp:two"],
    );
    assert.deepEqual(
      s.getSnapshot().queuedRows.map((r) => r.text),
      ["one", "two"],
    );
  });
  it("with steer on (default) a busy message still steers", async () => {
    const f = fake();
    f.submit = async () => ({ messageId: "m1", disposition: "steered" });
    const s = session(f);
    await s.steer("hey");
    assert.equal(f.submits[0]!.whenBusy, "steer");
  });
  it("with steer off a send that finds the hub busy retries as followUp", async () => {
    const f = fake();
    const calls: string[] = [];
    f.submit = async (b) => {
      calls.push(b.whenBusy);
      if (b.whenBusy === "reject") throw Object.assign(new Error("busy"), { status: 409, code: "busy" });
      return { messageId: "q1", disposition: "queued" };
    };
    const s = session(f);
    s.applyDetail(detail([]));
    s.setSteer(false);
    await s.send({ text: "x" });
    assert.deepEqual(calls, ["reject", "followUp"]);
  });
});

describe("ThreadSession hand-off answers", () => {
  const hand = (meta?: Record<string, unknown>) => pending("h1", { card: { tool: "thread_open", fields: [], ...(meta ? { meta } : {}) } });
  const open = (meta?: Record<string, unknown>) => {
    const f = fake();
    let listed = [hand(meta)];
    f.getResult = () => detail([], { pendingCards: listed });
    const s = session(f);
    s.applyDetail(detail([], { pendingCards: listed }));
    return { f, s, list: (...cards: never[]) => void (listed = cards) };
  };

  it("rejects a failed answer after reading the thread again, so the card is there exactly when the wolf still lists it", async () => {
    for (const [status, listed] of [
      [404, true],
      [404, false],
      [409, false],
      [500, true],
    ] as const) {
      const { f, s, list } = open();
      f.answer = async () => Promise.reject(Object.assign(new Error("boom"), { status }));
      if (!listed) list();
      await assert.rejects(s.answerHandoff("h1", true), /boom/);
      assert.deepEqual(callIds(s), listed ? ["h1"] : []);
      assert.equal(s.getSnapshot().error, null);
    }
  });

  it("keeps an accepted row card and shows what the wolf now says about it", async () => {
    const { f, s, list } = open({ row: "handoff" });
    list(hand({ row: "handoff", state: "opening" }));
    // wolfd answers every hand-off row with "queued" (cards/handoff-rows.ts): not the held-behind-other-cards "queued".
    f.answer = async () => ({ disposition: "queued" });
    await s.answerHandoff("h1", true);
    assert.equal(cardOf(s, "h1").heldAnswer, undefined);
    assert.equal(s.getSnapshot().note, null);
    assert.deepEqual(f.answers, [{ callId: "h1", answers: { confirm: { value: true } } }]);
    assert.equal(cardOf(s, "h1").card.meta?.["state"], "opening");
  });

  it("says nothing about holding when the row is gone before the wolf's answer arrives", async () => {
    const { f, s, list } = open({ row: "handoff" });
    f.answer = async () => {
      list();
      s.applyDetail(detail([]));
      return { disposition: "queued" };
    };
    await s.answerHandoff("h1", false);
    assert.equal(s.getSnapshot().note, null);
  });

  it("drops an accepted paged card, and keeps a held one with its answer", async () => {
    const a = open();
    await a.s.answerHandoff("h1", true);
    assert.deepEqual(callIds(a.s), []);
    const b = open();
    b.f.answer = async () => ({ disposition: "queued" });
    await b.s.answerHandoff("h1", true);
    assert.deepEqual(cardOf(b.s, "h1").heldAnswer, { confirm: { value: true } });
  });

  it("gives a second press in flight the first one's outcome and refuses the other answer, sending one request", async () => {
    const { f, s } = open();
    let fail!: () => void;
    f.answer = () => new Promise((_, rej) => (fail = () => rej(new Error("boom"))));
    const first = assert.rejects(s.answerHandoff("h1", true), /boom/);
    const second = assert.rejects(s.answerHandoff("h1", true), /boom/);
    await assert.rejects(s.answerHandoff("h1", false), /on its way/);
    await flush();
    fail();
    await Promise.all([first, second]);
    assert.equal(f.answers.length, 1);
  });
});

describe("ThreadSession settled asks", () => {
  it("keeps the same settled asks while a reply streams, and reads them again when the record changes", () => {
    const s = session(fake());
    const asked = (closed?: string) => ({
      ...msg("a1", "assistant", "asked"),
      tools: [{ callId: "q1", name: "ask_user", args: {}, card: { tool: "ask_user", title: "Q", fields: [] }, ...(closed ? { closed } : {}) }],
    });
    s.applyDetail(detail([asked("skipped")]));
    const before = s.getSnapshot().settled;
    assert.deepEqual(Object.keys(before), ["q1"]);
    s.applyEvent(ev(1000, { type: "turn-start", turnId: "t" }));
    s.applyEvent(ev(1001, { type: "text-delta", turnId: "t", text: "hi" }));
    assert.equal(s.getSnapshot().messages.length, 2);
    assert.equal(s.getSnapshot().settled, before);
    s.applyDetail(detail([asked()]));
    assert.deepEqual(Object.keys(s.getSnapshot().settled), []);
  });
});

describe("ThreadSession detail read in mid-turn", () => {
  const started = "2026-12-03T10:00:00.000Z";
  const row = (id: string, role: "user" | "assistant", text: string, when: string) => ({ ...msg(id, role, text), at: when });
  const midTurn = (messages: ReturnType<typeof msg>[]) => detail(messages, { busy: true, lastEventId: 40, turnStartedAt: started });
  const replayed = () => {
    const s = session(fake());
    s.applyEvent(ev(1, { type: "turn-start", turnId: "turn-1" }));
    s.applyEvent(ev(2, { type: "text-delta", turnId: "turn-1", text: "one " }));
    return s;
  };
  const old = row("entry-1", "assistant", "old reply", "2026-12-03T09:00:00.000Z");
  const prompt = row("entry-2", "user", "go", started);

  it("keeps a replayed command running, and its output and end still land", () => {
    const s = replayed();
    const tool = { turnId: "turn-1", callId: "c1", name: "bash" };
    const shown = () => {
      const part = s.getSnapshot().messages.flatMap((m) => m.parts.filter((p) => p.type === "tool-bash"));
      return part.map((p) => [p.state, p.output]);
    };
    s.applyEvent(ev(3, { ...tool, type: "tool-start", args: { command: "make" } }));
    const stored = { ...row("entry-3", "assistant", "one ", started), tools: [{ callId: "c1", name: "bash", args: { command: "make" }, textOffset: 4 }] };
    s.applyDetail(midTurn([old, prompt, stored as ReturnType<typeof msg>]));
    assert.deepEqual(shown(), [["input-streaming", undefined]]);
    s.applyEvent(ev(4, { ...tool, type: "tool-update", output: "line 1" }));
    assert.deepEqual(shown(), [["input-streaming", "line 1"]]);
    s.applyEvent(ev(5, { ...tool, type: "tool-end", result: "line 1", isError: false }));
    assert.equal(shown()[0]![0], "output-available");
  });

  it("keeps the replayed text, and the deltas after it still land", () => {
    const s = replayed();
    s.applyDetail(midTurn([old, prompt]));
    s.applyEvent(ev(3, { type: "text-delta", turnId: "turn-1", text: "two" }));
    assert.deepEqual(texts(s), ["assistant:old reply", "user:go", "assistant:one two"]);
    assert.equal(s.getSnapshot().status, "streaming");
  });

  it("does not show twice what the turn already stored, on either side of a steer", () => {
    const s = replayed();
    s.applyDetail(
      midTurn([
        old,
        prompt,
        row("entry-3", "assistant", "one ", started),
        row("entry-4", "user", "steer", started),
        row("entry-5", "assistant", "one ", started),
      ]),
    );
    assert.deepEqual(texts(s), ["assistant:old reply", "user:go", "user:steer", "assistant:one "]);
  });

  it("drops the live text when the record says the turn is over", () => {
    const s = replayed();
    s.applyDetail(detail([old, prompt, row("entry-3", "assistant", "one two", started)]));
    assert.deepEqual(texts(s), ["assistant:old reply", "user:go", "assistant:one two"]);
  });

  it("keeps an object shown by a step the turn has stored", () => {
    const s = replayed();
    const object = { objectId: "d1", kind: "decision", rev: 1, data: {} };
    s.applyDetail(midTurn([old, prompt, { ...row("entry-3", "assistant", "one ", started), objects: [object] } as ReturnType<typeof msg>]));
    assert.deepEqual(texts(s), ["assistant:old reply", "user:go", "assistant:", "assistant:one "]);
  });

  const call = (callId: string, textOffset: number) => ({
    callId,
    name: "bash",
    args: {},
    result: "ok",
    textOffset,
    ...(callId === "ask" ? { card: { kind: "ask", resolution: { kind: "answered", values: {} } } } : {}),
  });
  const merged = (text: string, tools: ReturnType<typeof call>[]) =>
    ({ ...row("entry-3", "assistant", text, "2026-12-03T09:00:00.000Z"), tools }) as ReturnType<typeof msg>;
  const answered = (reply: ReturnType<typeof msg>, steps: string[], after: ReturnType<typeof msg>[] = []) => {
    const s = session(fake());
    s.applyEvent(ev(1, { type: "turn-start", turnId: "turn-1" }));
    steps.forEach((text, i) => {
      if (text) s.applyEvent(ev(2 + i * 2, { type: "text-delta", turnId: "turn-1", text }));
      s.applyEvent(ev(3 + i * 2, { type: "tool-start", turnId: "turn-1", callId: `c${i + 1}`, name: "bash", args: {} }));
    });
    s.applyDetail(midTurn([reply, ...after]));
    const parts = s.getSnapshot().messages[0]!.parts;
    return [parts.map((p) => p.text ?? "").join(""), parts.flatMap((p) => p.toolCallId ?? [])];
  };

  it("cuts the resumed turn out of the reply a card answer left it in", () => {
    const reply = merged("earlier\n\none \n\ntwo ", [call("ask", 7), call("c1", 13), call("c2", 19)]);
    assert.deepEqual(answered(reply, ["one ", "two "]), ["earlier", ["ask"]]);
    assert.deepEqual(answered(merged("earlier\n\ntwo ", [call("ask", 7), call("c1", 7), call("c2", 13)]), ["", "two "]), ["earlier", ["ask"]]);
  });

  it("keeps the reply's text when the streamed text does not match what was stored", () => {
    const reply = merged("earlier\n\none ", [call("ask", 7), call("c1", 13)]);
    assert.deepEqual(answered(reply, ["ne "]), ["earlier\n\none ", ["ask"]]);
  });

  it("leaves an earlier reply whole when a new turn reuses its call id", () => {
    const plain = merged("check\n\nanswer", [call("c1", 5)]);
    assert.deepEqual(answered(plain, [""], [prompt]), ["check\n\nanswer", ["c1"]]);
    const asked = merged("check\n\nanswer", [call("ask", 5), call("c1", 5)]);
    assert.deepEqual(answered(asked, [""], [prompt]), ["check\n\nanswer", ["ask", "c1"]]);
  });

  it("still cuts the resumed turn when a steer follows the answer", () => {
    const reply = merged("earlier\n\none ", [call("ask", 7), call("c1", 13)]);
    assert.deepEqual(answered(reply, ["one "], [row("entry-4", "user", "steer", "2099-01-01T00:00:00.000Z")]), ["earlier", ["ask"]]);
  });
});

describe("ThreadSession snapshot in mid-turn", () => {
  const started = "2026-12-03T10:00:00.000Z";
  const prompt = msg("entry-1", "user", "go");
  const reply = (when: string) => ({
    ...msg("entry-2", "assistant", "one "),
    at: when,
    tools: [{ callId: "c1", name: "bash", args: {}, result: "cut", textOffset: 4 }],
  });
  const snapshot = (s: ThreadSession, row: ReturnType<typeof msg>, text: string) =>
    s.applyEvent(
      ev(9, {
        type: "snapshot",
        upToId: 9,
        thread: detail([prompt, row], { busy: true, turnStartedAt: started }),
        inFlight: { turnId: "turn-17", text },
      }),
    );
  const calls = (s: ThreadSession) => s.getSnapshot().messages.flatMap((m) => m.parts.flatMap((p) => p.toolCallId ?? []));

  it("keeps the finished reply before a turn that has no input of its own", () => {
    const s = session(fake());
    s.applyDetail(detail([prompt, reply(at)]));
    snapshot(s, reply(at), "");
    assert.deepEqual(texts(s), ["user:go", "assistant:one ", "assistant:"]);
    assert.deepEqual(calls(s), ["c1"]);
  });

  it("shows a stored step of the running turn once when the snapshot streams it", () => {
    const s = session(fake());
    s.applyDetail(detail([prompt, reply(started)], { busy: true, turnStartedAt: started }));
    snapshot(s, reply(started), "one ");
    assert.deepEqual(texts(s), ["user:go", "assistant:one "]);
    assert.deepEqual(calls(s), ["c1"]);
  });

  it("shows the finished reply on a fresh open, also one of tool calls with no text", () => {
    for (const text of ["one ", ""]) {
      const s = session(fake());
      snapshot(s, { ...reply(at), text, tools: reply(at).tools.map((t) => ({ ...t, textOffset: text.length })) } as never, "");
      assert.deepEqual(texts(s), ["user:go", `assistant:${text}`, "assistant:"]);
      assert.deepEqual(calls(s), ["c1"]);
    }
  });

  it("splits a stored reply that the running turn added to, so nothing shows twice", () => {
    const s = session(fake());
    const tools = [
      { callId: "c1", name: "bash", args: {}, result: "r", textOffset: 1 },
      { callId: "c2", name: "bash", args: {}, result: "r", textOffset: 8 },
    ];
    snapshot(s, { ...reply(at), text: "one\n\nnew", tools } as never, "new and more");
    assert.deepEqual(texts(s), ["user:go", "assistant:one", "assistant:new and more"]);
    assert.deepEqual(calls(s), ["c1", "c2"]);
  });

  it("keeps a turn resumed after a restart in one piece", () => {
    const s = session(fake());
    snapshot(s, { ...reply(at), id: "entry-18" }, "one ");
    assert.deepEqual(texts(s), ["user:go", "assistant:one "]);
    assert.deepEqual(calls(s), ["c1"]);
  });
});
