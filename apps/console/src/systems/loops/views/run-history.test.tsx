import { mountView, text, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { History } = await import("./run-history.tsx");

afterEach(unmountView);

const api = { work: { listLoopRuns: async () => ({ items: [] }) } };

describe("Run history", () => {
  it("lists the running run when the loop has no finished runs yet", async () => {
    const current = { runId: "r1", wolf: "atlas", status: "running" as const, startedAt: new Date().toISOString() };
    const m = await mountView(<History id="work-a" current={current} tz="UTC" />, { hash: "#/loops", api });
    assert.match(text(m.host), /running/);
    assert.doesNotMatch(text(m.host), /No runs yet/);
  });

  it("says no runs yet when there is neither a current nor a finished run", async () => {
    const m = await mountView(<History id="work-a" tz="UTC" />, { hash: "#/loops", api });
    assert.match(text(m.host), /No runs yet/);
  });
});

const catalog = [
  { provider: "anthropic", id: "big-1", label: "Opus 5" },
  { provider: "anthropic", id: "mid-1", label: "Sonnet 5" },
];
const finished = { runId: "r1", wolf: "atlas", status: "ok" as const, startedAt: "2026-12-20T08:00:00Z", endedAt: "2026-12-20T08:01:00Z", summary: "Done" };
const withRuns = (...items: unknown[]) => ({
  work: { listLoopRuns: async () => ({ items }) },
  models: { list: async () => ({ models: catalog }) },
});
const row = async (run: unknown, compact: boolean) => {
  const m = await mountView(<History id="work-a" tz="UTC" compact={compact} />, { hash: "#/loops", api: withRuns(run) });
  return text(m.host.querySelector("li")!);
};

for (const [layout, compact] of [
  ["list", false],
  ["detail panel", true],
] as const) {
  describe(`Run history models, ${layout}`, () => {
    it("names the model a run used, or its id when the catalog does not know it", async () => {
      assert.match(await row({ ...finished, model: { provider: "anthropic", id: "mid-1" } }, compact), /Sonnet 5/);
      await unmountView();
      assert.match(await row({ ...finished, model: { provider: "anthropic", id: "gone-9" } }, compact), /gone-9/);
    });

    it("says the picked model failed and the default was used", async () => {
      const run = { ...finished, model: { provider: "anthropic", id: "mid-1" }, fallbackFrom: { provider: "anthropic", id: "big-1" } };
      assert.match(await row(run, compact), /Opus 5 failed, used the default Sonnet 5/);
    });

    it("adds nothing to a run without a model", async () => {
      const line = await row(finished, compact);
      assert.doesNotMatch(line, /unknown|default|failed, used/i);
      assert.match(line, compact ? /1m 00s · Done(Open|$)/ : /1m 00sDone$/);
    });
  });
}
