import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupByMachine, type SidebarMachine } from "./machine-groups.ts";

const machine = (name: string, wolves: string[], online = true): SidebarMachine => ({ id: name.toLowerCase(), name, online, updating: false, wolves });
const shape = (machines: SidebarMachine[], items: string[]) => groupByMachine(machines, items, (w) => w).map((g) => [g.machine?.name ?? null, g.items]);

describe("groupByMachine", () => {
  it("orders machines by name whatever their case or online state", () => {
    const list = (online: boolean) => shape([machine("beta", ["two"], online), machine("Alpha", ["one"])], ["two", "one"]);
    const expected = [
      ["Alpha", ["one"]],
      ["beta", ["two"]],
    ];
    assert.deepEqual(list(true), expected);
    assert.deepEqual(list(false), expected);
  });

  it("keeps the item order inside a machine and puts unmatched wolves last", () => {
    assert.deepEqual(shape([machine("alpha", ["one", "two"])], ["stray", "two", "one"]), [
      ["alpha", ["two", "one"]],
      [null, ["stray"]],
    ]);
  });

  it("keeps a machine without wolves", () => {
    assert.deepEqual(shape([machine("alpha", []), machine("beta", ["one"])], ["one"]), [
      ["alpha", []],
      ["beta", ["one"]],
    ]);
  });
});
