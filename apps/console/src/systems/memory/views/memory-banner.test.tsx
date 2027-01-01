/** Seam: the Memory page. Memory off is one calm notice and asks for nothing that would fail; a failed load on a live wolf stays an error. */
import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { MemoryPage } = await import("./index.tsx");

afterEach(unmountView);

async function mount(state: string, reason: string, section: string) {
  const asked: string[] = [];
  const fail = (name: string) => async () => {
    asked.push(name);
    throw new Error("memory_unavailable");
  };
  const api = {
    wolves: { list: async () => ({ items: [{ name: "wolf1", status: "running" }], next: null }) },
    memory: { status: async () => ({ state, reason }), tree: fail("tree"), observations: fail("observations"), topics: fail("topics") },
  };
  const m = await mountView(<MemoryPage />, { hash: `#/memory?wolf=wolf1&section=${section}`, api });
  await tick(50);
  const retry = [...m.host.querySelectorAll("button")].filter((b) => b.textContent === "Retry");
  return { text: m.host.textContent ?? "", alerts: m.host.querySelectorAll('[role="alert"]').length, retry: retry.length, asked };
}

describe("Memory off", () => {
  for (const [state, reason] of [
    ["inert", "memory is inert: the extension is loaded but gated off (set `sandbox` or `memory.live` in wolf.yaml)"],
    ["off", "memory is off: disabled by memory.enabled: false"],
  ] as const) {
    it(`shows one neutral notice and no load error when the state is ${state}`, async () => {
      for (const section of ["observations", "topics"]) {
        const v = await mount(state, reason, section);
        assert.match(v.text, /Memory is offThis wolf does not save what it learns\./);
        assert.match(v.text, /memory\.live: true.*wolf\.yaml|wolf\.yaml.*memory\.live: true/);
        assert.doesNotMatch(v.text, /inert|gated|Couldn't load/i);
        assert.deepEqual({ alerts: v.alerts, retry: v.retry, asked: v.asked }, { alerts: 0, retry: 0, asked: [] });
        unmountView();
      }
    });
  }

  it("keeps the error and Retry when a load fails on a live wolf", async () => {
    const v = await mount("live", "running", "observations");
    assert.doesNotMatch(v.text, /Memory is off/);
    assert.ok(v.alerts > 0);
    assert.equal(v.retry, 1);
  });
});
