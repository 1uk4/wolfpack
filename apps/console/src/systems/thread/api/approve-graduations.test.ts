/** Seam: createSdkThreadApi().approveGraduations against a fake work client, injected sleep and clock. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSdkThreadApi } from "./index.ts";

type Req = { id: string; workId: string; kind: string; status: string; requestedBy: { wolf: string } };
const req = (id: string, workId: string, kind = "graduate", status = "pending", wolf = "howler"): Req => ({ id, workId, kind, status, requestedBy: { wolf } });

/** A work client whose list answers come from `lists` (the last repeats); decide failures from `failDecides` first. */
function setup(lists: (Req[] | Error)[], failDecides = 0, refused: string[] = []) {
  const decided: string[][] = [];
  let listCalls = 0;
  let fails = failDecides;
  let t = 0;
  const work = {
    listRequests: async () => {
      const r = lists[Math.min(listCalls++, lists.length - 1)]!;
      if (r instanceof Error) throw r;
      return { requests: r };
    },
    decideRequests: async ({ body }: { body: { decisions: { id: string; action: string }[] } }) => {
      if (fails-- > 0) throw new Error("decide down");
      decided.push(body.decisions.map((d) => d.id));
      return { results: body.decisions.map((d) => ({ id: d.id, ok: !refused.splice(refused.indexOf(d.id), refused.includes(d.id) ? 1 : 0).length })) };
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
  return { api, decided, sleeps, ctl, calls: () => listCalls };
}

describe("approveGraduations", () => {
  it("approves only pending graduate requests for the picked ids", async () => {
    const s = setup([[req("r1", "a"), req("r2", "b"), req("r3", "a", "archive"), req("r4", "a", "graduate", "approved")]]);
    await s.api.approveGraduations!(["a"], "howler", s.ctl.signal);
    assert.deepEqual(s.decided, [["r1"]]);
  });

  it("leaves another wolf's request for the same item alone", async () => {
    const s = setup([[req("r1", "a", "graduate", "pending", "other")]]);
    await s.api.approveGraduations!(["a"], "howler", s.ctl.signal);
    assert.deepEqual(s.decided, []);
  });

  it("retries only the requests the hub refused in a batch", async () => {
    const s = setup([[req("r1", "a"), req("r2", "b")], [req("r2", "b")]], 0, ["r2"]);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await s.api.approveGraduations!(["a", "b"], "howler", s.ctl.signal);
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(s.decided, [["r1", "r2"], ["r2"]]);
  });

  it("picks up a request that arrives on a later pass", async () => {
    const s = setup([[], [], [req("r1", "a")]]);
    await s.api.approveGraduations!(["a"], "howler", s.ctl.signal);
    assert.deepEqual(s.decided, [["r1"]]);
  });

  it("stops at the two-minute deadline", async () => {
    const s = setup([[]]);
    await s.api.approveGraduations!(["a"], "howler", s.ctl.signal);
    assert.ok(s.sleeps.reduce((a, b) => a + b, 0) <= 120_000 + 2000);
    assert.ok(s.calls() > 1 && s.calls() < 100);
    assert.deepEqual(s.decided, []);
  });

  it("makes no further calls once aborted", async () => {
    const s = setup([[]]);
    const p = s.api.approveGraduations!(["a"], "howler", s.ctl.signal);
    s.ctl.abort();
    await p;
    const after = s.calls();
    assert.ok(after <= 1);
    await s.api.approveGraduations!(["a"], "howler", s.ctl.signal);
    assert.equal(s.calls(), after);
  });

  it("retries a failed decide and a failed list", async () => {
    const s = setup([new Error("list down"), [req("r1", "a")]], 1);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await s.api.approveGraduations!(["a"], "howler", s.ctl.signal);
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(s.decided, [["r1"]]);
  });
});
