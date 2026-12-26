/** Seam: realBackend against a recording fake client. Catches `repo`/`workspace` sent in the body (wolfd reads them from the query; bodies are strict). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { realBackend } from "./service.ts";

describe("realBackend wolfd params", () => {
  it("sends repo and workspace as query, never in the body", async () => {
    const calls: Record<string, { query?: unknown; body?: Record<string, unknown> }> = {};
    const rec = (n: string) => async (a: { query?: unknown; body?: Record<string, unknown> }) => {
      calls[n] = a;
      return { sets: [] };
    };
    const api = {
      workspaceApi: {
        cleanupPlan: rec("cleanupPlan"),
        cleanupApply: rec("cleanupApply"),
        rebuildPlan: rec("rebuildPlan"),
        rebuild: rec("rebuild"),
        changes: rec("changes"),
      },
    };
    const b = realBackend(api as never);
    await b.cleanupPlan("w", "/r", ["/p"], "sub/repo");
    await b.cleanupApply("w", "/r", "t", ["/p"], "sub/repo");
    await b.rebuildPlan("w", "/r", "sub/repo");
    await b.rebuild("w", "/r", "d", true, "sub/repo");
    await b.changes("w", "id1", undefined, "spot");
    for (const n of ["cleanupPlan", "cleanupApply", "rebuildPlan", "rebuild"]) {
      assert.deepEqual(calls[n]!.query, { repo: "sub/repo" }, n);
      assert.equal("repo" in calls[n]!.body!, false, n);
    }
    assert.deepEqual(calls.changes!.query, { workspace: "spot" });
  });
});
