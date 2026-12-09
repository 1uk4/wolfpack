import { describe, expect, it } from "vitest";
import { ThreadRuntime } from "./thread.js";

/** A fake engine: input 1 is running; later submits queue and can be withdrawn like pi-durable's Submission.abort. */
function fakeEngine() {
  const queue: unknown[][] = [];
  let wake: (() => void) | undefined;
  let nextId = 2;
  const queued = new Set<number>();
  const submitted: string[] = [];
  const push = (b: unknown[]) => { queue.push(b); wake?.(); };
  const conv = {
    id: "1",
    async submit({ input }: { input: unknown; whenBusy: string }) {
      submitted.push(String(input));
      const id = nextId++;
      queued.add(id);
      push([{ type: "submission", record: { type: "input", status: "queued", id } }]);
      return { messageId: String(id), disposition: "queued" };
    },
    async withdraw(messageId: string) {
      const id = Number(messageId);
      if (queued.delete(id)) {
        push([{ type: "submission", record: { type: "input", status: "unanswered", reason: "aborted", id } }]);
        return "withdrawn";
      }
      return id === 1 ? "taken" : "unknown";
    },
    async abort() {
      const out: unknown[] = [{ type: "turn_end" }, { type: "run_end", inputs: [1] }, { type: "submission", record: { type: "input", status: "unanswered", reason: "aborted", id: 1 } }];
      for (const q of queued) out.push({ type: "submission", record: { type: "input", status: "unanswered", reason: "aborted", id: q } });
      queued.clear();
      push(out);
    },
    async watch() {
      return {
        snapshot: { type: "snapshot", run: { inputs: [1] }, entries: [], tools: [], nestedTools: [], compactions: [], inbox: [], agent: {}, usage: { models: {}, tools: {} } },
        batches: (async function* () {
          while (true) {
            const n = queue.shift();
            if (n) yield n;
            else await new Promise<void>((r) => (wake = r));
          }
        })(),
        stop: async () => {},
      };
    },
  };
  return { conv, submitted };
}

async function rig() {
  const eng = fakeEngine();
  const host = { name: "w", settleMs: 20, closing: () => false, emitWolf() {}, onError() {}, stallTimeoutMs: 0 } as never;
  const rt = new ThreadRuntime({ id: "w/home" } as never, eng.conv as never, host);
  await rt.attach();
  return { eng, rt };
}

describe("withdraw a queued submission", () => {
  it("removes a queued follow-up so an abort afterwards does not resend it", async () => {
    const { eng, rt } = await rig();
    const ack = await rt.submit("later", "followUp");
    expect(ack.disposition).toBe("queued");
    await rt.withdraw(ack.messageId);
    await rt.abort();
    await new Promise((r) => setTimeout(r, 100));
    expect(eng.submitted).toEqual(["later"]); // sent once, never re-submitted as the next turn
  });

  it("answers conflict for a submission already taken and not_found for an unknown one", async () => {
    const { rt } = await rig();
    await expect(rt.withdraw("1")).rejects.toMatchObject({ code: "conflict" });
    await expect(rt.withdraw("77")).rejects.toMatchObject({ code: "not_found" });
  });

  it("a × on the original id still withdraws the message an abort already re-sent under a new id", async () => {
    const { eng, rt } = await rig();
    const ack = await rt.submit("later", "followUp"); // id 2
    await rt.abort();
    await new Promise((r) => setTimeout(r, 100));
    expect(eng.submitted).toEqual(["later", "later"]); // the abort re-sent it as id 3
    await rt.withdraw(ack.messageId); // the console row still holds id 2
    await rt.abort();
    await new Promise((r) => setTimeout(r, 100));
    expect(eng.submitted).toEqual(["later", "later"]); // not re-sent a second time
  });
});
