import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupByMachine, type WorkspaceInstance } from "./registry.ts";

const i = (id: string, host: string, workspace: string, presence: "online" | "offline"): WorkspaceInstance => ({
  id,
  host,
  workspace,
  wolf: "w",
  path: `/r/${workspace}`,
  seenAt: "x",
  presence,
});

describe("groupByMachine", () => {
  it("groups instances per host, sorted by workspace, and flags a host with nothing online", () => {
    const g = groupByMachine([i("1", "mac", "orchard", "online"), i("2", "sfo", "wolfpack", "offline"), i("3", "mac", "wolfpack", "online")]);
    assert.deepEqual(
      g.map((m) => [m.host, m.offline, m.instances.map((x) => x.workspace)]),
      [
        ["mac", false, ["orchard", "wolfpack"]],
        ["sfo", true, ["wolfpack"]],
      ],
    );
  });
});
