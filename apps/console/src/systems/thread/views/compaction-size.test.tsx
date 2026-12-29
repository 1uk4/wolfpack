import { button, createConnectionStore, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { CompactionSize } = await import("./compaction-size.tsx");

afterEach(unmountView);

const context = {
  tokens: 90_000,
  window: 200_000,
  startAt: 150_000,
  waitAt: 183_616,
  minStartAt: 20_000,
  maxStartAt: 150_848,
  compactions: { count: 0 },
  compacting: false,
};

function fakeApi(opts: { editable?: boolean; conflict?: boolean } = {}) {
  const puts: unknown[] = [];
  let reads = 0;
  const api = {
    wolves: {
      settingsView: async () => {
        reads++;
        const changed = opts.conflict && reads > 1;
        return {
          etag: changed ? "e2" : "e1",
          config: changed ? { compaction: { startAt: 60_000 } } : {},
          editable: opts.editable === false ? [] : ["compaction.startAt"],
        };
      },
      updateSettings: async (a: unknown, o: unknown) => {
        puts.push([a, o]);
        if (opts.conflict) throw new V1ClientError("precondition_failed", "changed", undefined, undefined, 412);
        return {};
      },
    },
  };
  return { api, puts };
}

async function mount(api: unknown, over: Partial<typeof context> = {}, connection = createConnectionStore()) {
  const saved: number[] = [];
  const { host } = await mountView(<CompactionSize wolf="alpha" context={{ ...context, ...over }} onSaved={async () => void saved.push(1)} />, {
    hash: "#/",
    api,
    connection,
  });
  return { host, saved };
}
const click = async (host: Element, name: RegExp) => {
  await act(async () => {
    button(host, name)!.click();
    await tick();
  });
};
const type = async (host: Element, value: string) => {
  const input = host.querySelector("input")!;
  const key = Object.keys(input).find((k) => k.startsWith("__reactProps"))!;
  await act(async () => {
    (input as unknown as Record<string, { onChange(e: unknown): void }>)[key]!.onChange({ target: { value } });
    await tick();
  });
};
const save = async (host: Element) => {
  assert.equal(button(host, /^Save$/)!.disabled, false);
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await tick();
  });
  await act(async () => {
    await tick();
  });
};
const written = (startAt: number | null) => [[{ path: { name: "alpha" }, body: { set: { "compaction.startAt": startAt } } }, { ifMatch: "e1" }]];

describe("CompactionSize", () => {
  it("saves the typed size in tokens, warning when it is below the current context", async () => {
    const { api, puts } = fakeApi();
    const { host, saved } = await mount(api);
    assert.match(text(host), /Compacts at 150k/);
    await click(host, /^Edit$/);
    assert.doesNotMatch(text(host), /compact soon/);
    await type(host, "80");
    assert.match(text(host), /all of alpha's threads\. This thread will compact soon/);
    await save(host);
    assert.deepEqual(puts, written(80_000));
    assert.equal(saved.length, 1);
    assert.equal(host.querySelector("form"), null);
  });

  it("removes the setting on Use default", async () => {
    const { api, puts } = fakeApi();
    const { host } = await mount(api);
    await click(host, /^Edit$/);
    await click(host, /^Use default$/);
    assert.deepEqual(puts, written(null));
  });

  it("shows the model's range and refuses a size outside it", async () => {
    const { api } = fakeApi();
    const { host } = await mount(api);
    await click(host, /^Edit$/);
    assert.match(text(host), /From 20k to 150k/);
    for (const bad of ["19", "151", "20.5", ""]) {
      await type(host, bad);
      assert.equal(button(host, /^Save$/)!.disabled, true, bad);
    }
  });

  it("reloads the value and says so on a conflict", async () => {
    const { api } = fakeApi({ conflict: true });
    const { host, saved } = await mount(api);
    await click(host, /^Edit$/);
    await type(host, "80");
    await save(host);
    assert.match(text(host), /changed elsewhere and were reloaded/);
    assert.equal(host.querySelector("input")!.value, "60");
    assert.equal(saved.length, 1);
  });

  it("shows the server's error when a save fails", async () => {
    const { api } = fakeApi();
    api.wolves.updateSettings = async () => {
      throw new V1ClientError("invalid_request", "wolf.yaml has a syntax error", undefined, undefined, 400);
    };
    const { host } = await mount(api);
    await click(host, /^Edit$/);
    await save(host);
    assert.equal(host.querySelector('[role="alert"]')?.textContent, "wolf.yaml has a syntax error");
  });

  it("shows the size without an edit control when settings cannot be written", async () => {
    const { host } = await mount(fakeApi({ editable: false }).api);
    assert.match(text(host), /Compacts at 150k/);
    assert.equal(button(host, /^Edit$/), undefined);
  });

  it("says so when automatic compaction is off", async () => {
    const { host } = await mount(fakeApi().api, { startAt: undefined as never, waitAt: undefined as never });
    assert.match(text(host), /Automatic compaction is off/);
  });
});
