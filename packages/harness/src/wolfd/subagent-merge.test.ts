import { describe, expect, it } from "vitest";
import type { ThreadEvent } from "@wolfpack/protocol";
import { ShipEvents } from "./subagent-merge.js";

const call = (callId: string, result: string, isError = false): ThreadEvent[] =>
  [
    { type: "tool-start", callId, name: "task_done", args: {} },
    { type: "tool-end", callId, name: "task_done", result, isError },
  ] as unknown as ThreadEvent[];
const run = (events: ThreadEvent[]) => {
  const ships = new ShipEvents();
  return events.map((e) => ships.seeShip(e)).filter(Boolean);
};

describe("ShipEvents", () => {
  it("reads the shipped id and the end-of-feature marker from a task_done result", () => {
    expect(run(call("a", "Shipped: work-wolfpack-t1\nLast task of work-wolfpack-f1 shipped.\nBound to F"))).toEqual([{ id: "work-wolfpack-t1", lastOf: "work-wolfpack-f1" }]);
  });

  it("an ordinary ship, a failed call and a result without Shipped: carry no marker", () => {
    expect(run(call("a", "Shipped: work-wolfpack-t1\nBound to next: [work-wolfpack-t2]"))).toEqual([{ id: "work-wolfpack-t1" }]);
    expect(run(call("b", "Shipped: work-wolfpack-t1\nLast task of work-wolfpack-f1 shipped.", true))).toEqual([]);
    expect(run(call("c", "Asked the user to confirm.\nLast task of work-wolfpack-f1 shipped."))).toEqual([]);
  });
});
