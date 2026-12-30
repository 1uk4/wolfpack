/** Seam: the rendered Usage page on a fake SDK: a failed limits request stays in its own section. */
import { mountView, tick, unmountView } from "../../testing/mount-view";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { UsageView } from "./views/usage-view";

const m = { calls: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 42, otherUsd: 0, unpriced: 0 };
const today = new Date().toISOString().slice(0, 10);
const KEYS: Record<string, string> = { day: today, wolf: "atlas", step: "chat", model: "model-a", project: "(none)" };

const api = (limits: () => Promise<unknown>) => ({
  wolves: { list: async () => ({ items: [] }) },
  usage: {
    stats: async ({ query }: { query: { by: string } }) => ({ by: query.by, groups: [{ key: KEYS[query.by], ...m }], total: m }),
    limits,
  },
});
const mount = async (limits: () => Promise<unknown>) => {
  document.documentElement.dataset.motion = "off";
  const view = await mountView(<UsageView />, { hash: "#/usage", api: api(limits) });
  await tick();
  return view.host;
};

describe("usage page", () => {
  afterEach(unmountView);

  it("shows Not available when the limits request fails and keeps the rest of the page", async () => {
    const host = await mount(() => Promise.reject(new Error("down")));
    const limits = host.querySelector('[aria-label="Plan limits"]')!;
    assert.match(limits.textContent!, /Not available/);
    assert.match(host.textContent!, /atlas/);
    assert.match(host.textContent!, /\$42/);
    assert.match(host.textContent!, /No project/);
  });

  it("has no limits section when nothing is connected", async () => {
    const host = await mount(async () => ({ entries: [] }));
    assert.equal(host.querySelector('[aria-label="Plan limits"]'), null);
    assert.match(host.textContent!, /atlas/);
  });
});
