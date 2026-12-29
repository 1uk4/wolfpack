/** The races around an owner reply to a loop run, with an engine that answers when the test says. */
import { describe, expect, it, vi } from "vitest";
import { ThreadRuntime } from "../threads/thread.js";

type Ack = { messageId: string; disposition: string };

function thread(closed: boolean, withdraws: "withdrawn" | "taken" = "withdrawn") {
  const sends: Array<{ ok: (a?: Partial<Ack>) => void; refuse: () => void }> = [];
  const withdrawn: string[] = [];
  const conv = {
    id: "1",
    submit: () =>
      new Promise<Ack>((resolve, reject) =>
        sends.push({
          ok: (a) => resolve({ messageId: String(sends.length), disposition: "queued", ...a }),
          refuse: () => reject(new Error("engine said no")),
        }),
      ),
    withdraw: async (id: string) => (withdrawn.push(id), withdraws),
  };
  const host = { name: "w", emitWolf: () => {}, onError: () => {}, settleMs: 10, focus: { get: () => undefined } };
  const summary = { id: "w/loop-x", kind: "loop", title: "x", settings: { tier: "main", autonomy: "hands-off", steer: true } };
  const rt = new ThreadRuntime({ ...summary, ...(closed ? { closed: true, closedReason: "loop run finished" } : {}) } as never, conv as never, host as never);
  const errors: string[] = [];
  rt.observe((e) => {
    if (e.type === "error") errors.push(e.message);
  });
  const say = (text: string) => rt.submit(text, "steer", [], { origin: "owner" });
  const sent = (n: number) => vi.waitFor(() => expect(sends).toHaveLength(n));
  const finish = () => {
    rt.summary = { ...rt.summary, closed: true, closedReason: "loop run finished" };
    rt.retireRun();
  };
  return { rt, sends, sent, say, finish, errors, withdrawn };
}

describe("an owner message sent as the run finishes", () => {
  it("is reported not sent when the run ended before the engine answered", async () => {
    const t = thread(false);
    const ack = t.say("LATE NOTE");
    await t.sent(1);
    t.finish();
    t.sends[0].ok();
    await ack;
    expect(t.errors).toEqual(['Not sent, because the loop run ended: "LATE NOTE"']);
    expect(t.withdrawn).toEqual(["1"]);
    expect(t.rt.ownerRepliedAt).toBeUndefined();
  });

  it("becomes the owner's chat turn when the engine already has it", async () => {
    const t = thread(false, "taken");
    const ack = t.say("LATE NOTE");
    await t.sent(1);
    t.finish();
    t.sends[0].ok();
    await ack;
    expect(t.errors).toEqual([]);
    expect(t.rt.ownerRepliedAt).toEqual(expect.any(String));
    expect(t.rt.settings.autonomy).toBe("ask");
  });

  it("holds the run open from the moment it arrives until it is placed", async () => {
    const t = thread(false);
    const ack = t.say("NOTE");
    await t.sent(1);
    expect(t.rt.hasQueuedInput).toBe(true);
    t.sends[0].ok();
    await ack;
    expect(t.rt.hasQueuedInput).toBe(true); // accepted, its queued record not pumped yet
    t.finish();
    await vi.waitFor(() => expect(t.errors).toEqual(['Not sent, because the loop run ended: "NOTE"']));
    expect(t.withdrawn).toEqual(["1"]);
  });
});

describe("a refused reply to a finished run", () => {
  it("leaves the thread finished", async () => {
    const t = thread(true);
    const ack = t.say("why?");
    await t.sent(1);
    t.sends[0].refuse();
    await expect(ack).rejects.toMatchObject({ code: "engine_error" });
    expect(t.rt.ownerRepliedAt).toBeUndefined();
    expect(t.rt.settings.autonomy).toBe("hands-off");
  });

  it("does not undo a reply accepted meanwhile", async () => {
    const t = thread(true);
    const first = t.say("one");
    await t.sent(1);
    const second = t.say("two");
    await t.sent(2);
    t.sends[1].ok();
    await second;
    t.sends[0].refuse();
    await expect(first).rejects.toMatchObject({ code: "engine_error" });
    expect(t.rt.ownerRepliedAt).toEqual(expect.any(String));
    expect(t.rt.settings).toMatchObject({ autonomy: "ask", autoShip: false });
  });
});
