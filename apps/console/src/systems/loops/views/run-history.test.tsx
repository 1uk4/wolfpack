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
