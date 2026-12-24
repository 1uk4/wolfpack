import { mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { LoopsView } = await import("./loops-view.tsx");

afterEach(unmountView);

describe("Loops page list states", () => {
  it("shows No loops yet and no error when the hub has no loops", async () => {
    const api = { work: { listLoops: async () => ({ timezone: "UTC", items: [], next: null }) } };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await tick();
    assert.match(text(m.host), /No loops yet/);
    assert.doesNotMatch(text(m.host), /Could not load loops/);
  });

  it("shows Could not load loops with Retry when the hub refuses the list", async () => {
    // 403, not 500: the query client retries a 5xx with a multi-second delay, a refusal fails at once.
    const api = { work: { listLoops: async () => Promise.reject(Object.assign(new Error("forbidden"), { status: 403 })) } };
    const m = await mountView(<LoopsView />, { hash: "#/loops", api });
    await tick();
    assert.match(text(m.host), /Could not load loops/);
    assert.match(text(m.host), /Retry/);
  });
});
