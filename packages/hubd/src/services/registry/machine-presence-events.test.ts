import { describe, expect, it } from "vitest";
import { createMachinePresence } from "./machine-presence.js";
import { createMachinePresenceEvents } from "./machine-presence-events.js";

/** The store and the diff, with a fake clock and a recording bus: no server. */
function setup() {
  let clock = 1_000_000;
  const out: { type: string; data: any }[] = [];
  let diff: () => void = () => {};
  const store = createMachinePresence(
    () => clock,
    () => diff(),
  );
  diff = createMachinePresenceEvents(store, { emitV1: (type: string, data: unknown) => void out.push({ type, data }) } as never);
  return { store, out, advance: (ms: number) => (clock += ms) };
}
const body = { machine: "mac", version: "0.1.19", channel: "main" } as const;

describe("presence events", () => {
  it("a console that expires yields one offline presence.changed and nothing after; coming back yields online again", () => {
    const s = setup();
    s.store.setConsole("tok", "c1", body);
    expect(s.out.map((e) => e.data)).toEqual([{ subject: "mac/c1", kind: "device", online: true, focus: null }]);
    s.advance(60_000); // past the console TTL
    s.store.sweep();
    s.store.sweep();
    expect(s.out.map((e) => e.data.online)).toEqual([true, false]);
    s.store.setConsole("tok", "c1", body);
    expect(s.out.map((e) => e.data.online)).toEqual([true, false, true]);
  });
});
