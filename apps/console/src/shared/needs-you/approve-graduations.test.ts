/** Seam: createSdkThreadApi().approveGraduations against a fake work client, injected sleep and clock. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSdkThreadApi } from "../../systems/thread/api/index.ts";
import { approvePicks, cancelSuperseded, hasApprovals } from "./approve-graduations.ts";

type Req = { id: string; workId: string; kind: string; status: string; requestedBy: { wolf: string }; requestedAt: string };
const RAISED = "2026-12-27T09:00:00.000Z";
const at = (seconds: number) => new Date(Date.parse(RAISED) + seconds * 1000).toISOString();
const req = (id: string, workId: string, kind = "graduate", status = "pending", wolf = "howler", requestedAt = at(60)): Req => ({
  id,
  workId,
  kind,
  status,
  requestedBy: { wolf },
  requestedAt,
});

/** A work client whose list answers come from `lists` (the last repeats). The first `failDecides` decide calls throw; each id in `refused` is refused once. */
function setup(lists: (Req[] | Error)[] | ((ms: number) => Req[]), failDecides = 0, refused: string[] = []) {
  const stillRefused = new Set(refused);
  const signals: (AbortSignal | undefined)[] = [];
  const decided: string[][] = [];
  let listCalls = 0;
  let fails = failDecides;
  let t = 0;
  const work = {
    listRequests: async (_args: unknown, opts?: { signal?: AbortSignal }) => {
      signals.push(opts?.signal);
      const n = listCalls++;
      const r = typeof lists === "function" ? lists(t) : lists[Math.min(n, lists.length - 1)]!;
      if (r instanceof Error) throw r;
      return { requests: r };
    },
    decideRequests: async ({ body }: { body: { decisions: { id: string; action: string }[] } }, opts?: { signal?: AbortSignal }) => {
      signals.push(opts?.signal);
      if (fails-- > 0) throw new Error("decide down");
      decided.push(body.decisions.map((d) => d.id));
      // `delete` is true only the first time: that call refuses the id, a retry accepts it.
      return { results: body.decisions.map((d) => ({ id: d.id, ok: !stillRefused.delete(d.id) })) };
    },
  };
  const sleeps: number[] = [];
  const ctl = new AbortController();
  const api = createSdkThreadApi({ threads: {}, work } as never, {
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    now: () => t,
  });
  const approve = (ids: string[], raisedAt = RAISED) => api.approveGraduations!(ids, "howler", raisedAt, ctl.signal);
  return { approve, decided, sleeps, ctl, signals, calls: () => listCalls };
}

describe("approveGraduations", () => {
  it("stops a poll only for a newer graduation card of the same wolf that offers one of its picks", () => {
    let signal: AbortSignal | undefined;
    const api = { approveGraduations: (_i: string[], _w: string, _r: string, s?: AbortSignal) => ((signal = s), new Promise<void>(() => undefined)) };
    const card = (values: string[], wolf = "howler") => ({
      tool: "task_graduate",
      meta: { wolf },
      fields: [{ id: "picked", kind: "multi" as const, label: "Pick", options: values.map((value) => ({ value, label: value })) }],
    });
    approvePicks(api as never, "t", { callId: "c1", card: card(["a"]), raisedAt: at(0) }, { picked: { value: ["a"] } });
    const listed = (callId: string, seconds: number, values: string[], wolf?: string) => ({ callId, raisedAt: at(seconds), card: card(values, wolf) });
    cancelSuperseded(api as never, [listed("c1", 60, ["a"]), listed("c0", -60, ["a"]), listed("c2", 60, ["b"]), listed("c3", 60, ["a"], "other")]);
    cancelSuperseded(api as never, []);
    assert.equal(signal!.aborted, false);
    cancelSuperseded(api as never, [listed("c4", 60, ["a", "b"])]);
    assert.equal(signal!.aborted, true);
    assert.equal(hasApprovals(api as never), false);
  });

  it("approves only pending graduate requests for the picked ids", async () => {
    const s = setup([[req("r1", "a"), req("r2", "b"), req("r3", "a", "archive"), req("r4", "a", "graduate", "approved")]]);
    await s.approve(["a"]);
    assert.deepEqual(s.decided, [["r1"]]);
  });

  it("leaves another wolf's request for the same item alone", async () => {
    const s = setup([[req("r1", "a", "graduate", "pending", "other")]]);
    await s.approve(["a"]);
    assert.deepEqual(s.decided, []);
  });

  it("retries only the requests the hub refused in a batch", async () => {
    const s = setup([[req("r1", "a"), req("r2", "b")], [req("r2", "b")]], 0, ["r2"]);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await s.approve(["a", "b"]);
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(s.decided, [["r1", "r2"], ["r2"]]);
  });

  it("picks up a request that arrives on a later pass", async () => {
    const s = setup([[], [], [req("r1", "a")]]);
    await s.approve(["a"]);
    assert.deepEqual(s.decided, [["r1"]]);
  });

  it("leaves a request filed before the card was raised, or too close to tell, in Needs you", async () => {
    const s = setup([[req("old", "a", "graduate", "pending", "howler", at(-600)), req("near", "b", "graduate", "pending", "howler", at(2))]]);
    await s.approve(["a", "b"]);
    assert.deepEqual(s.decided, []);
  });

  it("approves nothing when the card has no usable raised time", async () => {
    const s = setup([[req("r1", "a")]]);
    await s.approve(["a"], "");
    assert.deepEqual(s.decided, []);
    assert.equal(s.calls(), 0);
  });

  it("approves a request that arrives late but inside the window", async () => {
    const s = setup((ms) => (ms >= 20 * 60_000 ? [req("r1", "a")] : []));
    await s.approve(["a"]);
    assert.deepEqual(s.decided, [["r1"]]);
  });

  it("ends after thirty minutes, polling slowly past the first two", async () => {
    const s = setup([[]]);
    await s.approve(["a"]);
    assert.equal(
      s.sleeps.reduce((a, b) => a + b, 0),
      30 * 60_000,
    );
    assert.equal(s.calls(), 60 + 112);
    assert.deepEqual(s.decided, []);
  });

  it("gives every list and decide call the cancel signal", async () => {
    const s = setup([[req("r1", "a")]]);
    await s.approve(["a"]);
    assert.deepEqual(s.signals, [s.ctl.signal, s.ctl.signal]);
  });

  it("makes no further calls once aborted", async () => {
    const s = setup([[]]);
    const p = s.approve(["a"]);
    s.ctl.abort();
    await p;
    const after = s.calls();
    assert.ok(after <= 1);
    await s.approve(["a"]);
    assert.equal(s.calls(), after);
  });

  it("retries a failed decide and a failed list", async () => {
    const s = setup([new Error("list down"), [req("r1", "a")]], 1);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await s.approve(["a"]);
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(s.decided, [["r1"]]);
  });
});
