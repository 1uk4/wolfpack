/** Messages that are not the owner's, waiting in a thread's queue: what a Stop, an ended sub-agent and a restart do with them. */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFocusStore } from "../../adapters/focus-store.js";
import { ThreadRuntime } from "../thread.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDen = () => {
  const d = mkdtempSync(join(tmpdir(), "wolfd-queue-"));
  dirs.push(d);
  return d;
};
const settle = () => new Promise((r) => setTimeout(r, 100));

/** An engine with input 1 running: later submits queue, and an abort withdraws them all. */
function fakeEngine() {
  const batches: unknown[][] = [];
  let wake: (() => void) | undefined;
  let nextId = 2;
  const queued: number[] = [];
  const submitted: string[] = [];
  const fail = { submits: false };
  /** Set to keep a submit in flight until it resolves. */
  const gate: { wait?: Promise<void> } = {};
  const inbox: { id: number; mode: string }[] = [];
  const push = (b: unknown[]) => {
    batches.push(b);
    wake?.();
  };
  const aborted = (id: number) => ({ type: "submission", record: { type: "input", status: "unanswered", reason: "aborted", id } });
  const conv = {
    id: "1",
    async submit({ input }: { input: unknown }) {
      submitted.push(String(input));
      await gate.wait;
      if (fail.submits) throw new Error("engine down");
      const id = nextId++;
      queued.push(id);
      push([{ type: "submission", record: { type: "input", status: "queued", id } }]);
      return { messageId: String(id), disposition: "queued" };
    },
    async withdraw() {
      return "unknown";
    },
    async abort() {
      push([{ type: "turn_end" }, { type: "run_end", inputs: [1] }, aborted(1), ...queued.splice(0).map(aborted)]);
    },
    async watch() {
      const snapshot = { type: "snapshot", run: { inputs: [1] }, entries: [], tools: [], nestedTools: [], compactions: [], inbox: [...inbox], agent: {} };
      return {
        snapshot: { ...snapshot, usage: { models: {}, tools: {} } },
        batches: (async function* () {
          while (true) {
            const n = batches.shift();
            if (n) yield n;
            else await new Promise<void>((r) => (wake = r));
          }
        })(),
        stop: async () => {},
      };
    },
  };
  return { conv, submitted, fail, inbox, push, gate };
}

async function rig(den = tempDen(), extra: object = {}, summary: object = { id: "w/home" }, eng = fakeEngine()) {
  const base = { name: "w", den, focus: createFocusStore(undefined), settleMs: 20, closing: () => false, emitWolf() {}, onError() {}, stallTimeoutMs: 0 };
  const rt = new ThreadRuntime(summary as never, eng.conv as never, { ...base, ...extra } as never);
  await rt.attach();
  return { den, eng, rt };
}

describe("a non-owner message in the queue", () => {
  it("is named as not kept when a stopped sub-agent drops it beside the owner's kept text", async () => {
    const childOwner = { canResend: async () => false, keep: async () => ({ state: "stopped", kept: true }) };
    const { rt } = await rig(tempDen(), { childOwner }, { id: "w/sub-1", kind: "subagent", title: "a" });
    const errors: string[] = [];
    rt.observe((ev) => ev.type === "error" && errors.push(ev.message));
    await rt.submit("mine", "followUp", [], { origin: "owner", viaManager: true });
    await rt.submit("from the parent", "followUp", [], { origin: "agent", viaManager: true });
    await rt.abort();
    await settle();
    expect(errors).toEqual([
      'Not re-sent, because the sub-agent was stopped. Kept, and delivered if it is resumed: "mine" Not kept, as you did not write it: "from the parent"',
    ]);
  });

  it("is not sent after a restart once a × removed it, when its re-send had failed twice", async () => {
    const first = await rig();
    const ack = await first.rt.submit("from a wolf", "followUp", [], { origin: "agent" });
    first.eng.fail.submits = true;
    await first.rt.abort();
    await settle();
    expect(first.eng.submitted).toEqual(["from a wolf", "from a wolf", "from a wolf"]);
    await first.rt.withdraw(ack.messageId);
    const next = await rig(first.den);
    await next.rt.abort();
    await settle();
    expect(next.eng.submitted).toEqual([]);
  });

  it("is kept in a file only its owner can read, even over a leftover temp file", async () => {
    const den = tempDen();
    mkdirSync(join(den, "queued"));
    const file = join(den, "queued", "w%2Fhome.json");
    writeFileSync(`${file}.tmp`, "");
    chmodSync(`${file}.tmp`, 0o644);
    const { rt } = await rig(den);
    await rt.submit("from a wolf", "followUp", [], { origin: "agent" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("input the engine still has queued", () => {
  it("counts as queued after a restart, until a resync shows it gone", async () => {
    const eng = fakeEngine();
    eng.inbox.push({ id: 7, mode: "followUp" });
    const { rt } = await rig(tempDen(), {}, { id: "w/home" }, eng);
    expect(rt.hasQueuedInput).toBe(true);
    eng.push([{ type: "snapshot", entries: [], tools: [], nestedTools: [], compactions: [], inbox: [], agent: {}, usage: { models: {}, tools: {} } }]);
    await settle();
    expect(rt.hasQueuedInput).toBe(false);
  });
});

describe("sub-agent results held by a Stop", () => {
  it("are released by a submit made after it, not by one that was already on its way", async () => {
    const calls: string[] = [];
    const { rt, eng } = await rig(tempDen(), { holdDeliveries: () => calls.push("hold"), releaseDeliveries: () => calls.push("release") });
    let open!: () => void;
    eng.gate.wait = new Promise<void>((r) => (open = r));
    const inFlight = rt.submit("on its way", "followUp", [], { origin: "owner" });
    await settle();
    await rt.abort({ fromOwner: true });
    open();
    await inFlight;
    expect(calls).toEqual(["hold"]);
    await rt.submit("after the stop", "followUp", [], { origin: "owner" });
    expect(calls).toEqual(["hold", "release"]);
  });
});
