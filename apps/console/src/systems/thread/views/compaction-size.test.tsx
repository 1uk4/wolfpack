import "../../../testing/dom.ts";
import { button, createConnectionStore, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";
import type { ThreadContext } from "@wolfpack/protocol";
import type { ThreadApi } from "../api";

const { CompactionSize } = await import("./compaction-size.tsx");
const { useThreadContext } = await import("./use-thread-context.ts");
const { useRefreshOnWolfSettings } = await import("../../../shared/query/frame-hooks.ts");

afterEach(unmountView);

let focused: Element | null = null;
(window as unknown as { HTMLElement: { prototype: { focus: () => void } } }).HTMLElement.prototype.focus = function (this: Element) {
  focused = this;
};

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

function fakeApi(opts: { editable?: boolean; saved?: number } = {}) {
  const puts: unknown[] = [];
  const state = { etag: 1, saved: opts.saved };
  const api = {
    wolves: {
      settingsView: async () => ({
        etag: `e${state.etag}`,
        config: state.saved === undefined ? {} : { compaction: { startAt: state.saved } },
        editable: opts.editable === false ? [] : ["compaction.startAt"],
      }),
      updateSettings: async (a: { body: { set: Record<string, number | null> } }, o: { ifMatch: string }) => {
        puts.push([a, o]);
        if (o.ifMatch !== `e${state.etag}`) throw new V1ClientError("precondition_failed", "changed", undefined, undefined, 412);
        state.etag++;
        state.saved = a.body.set["compaction.startAt"] ?? undefined;
        return {};
      },
    },
  };
  const elsewhere = (size: number) => {
    state.etag++;
    state.saved = size;
  };
  return { api, puts, state, elsewhere };
}

async function mount(api: unknown, over: Partial<ThreadContext> = {}, connection = createConnectionStore()) {
  return mountView(<CompactionSize wolf="alpha" context={{ ...context, ...over }} />, { hash: "#/", api, connection });
}
const settle = () =>
  act(async () => {
    await tick();
  });
const click = async (host: Element, name: RegExp) => {
  await act(async () => {
    button(host, name)!.click();
    await tick();
  });
  await settle();
};
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await tick();
  });
const field = (host: Element) => host.querySelector("input")!;
const save = async (host: Element) => {
  assert.equal(button(host, /^Save$/)!.disabled, false);
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await tick();
  });
  await settle();
};
const written = (startAt: number | null) => [[{ path: { name: "alpha" }, body: { set: { "compaction.startAt": startAt } } }, { ifMatch: "e1" }]];

function Thread({ id, threads }: { id: string; threads: ThreadApi }) {
  const { context: now, refresh } = useThreadContext(threads, id, "idle");
  useRefreshOnWolfSettings("alpha", refresh);
  return <section data-thread={id}>{now && <CompactionSize wolf="alpha" context={now} />}</section>;
}

describe("CompactionSize", () => {
  it("saves the typed size in tokens, warning when it is below the current context", async () => {
    const { api, puts } = fakeApi();
    const { host } = await mount(api);
    assert.match(text(host), /Compacts at 150k/);
    await click(host, /^Edit$/);
    assert.doesNotMatch(text(host), /next turn/);
    await type(field(host), "80");
    assert.match(text(host), /all of alpha's threads\. This thread will compact on its next turn/);
    await save(host);
    assert.deepEqual(puts, written(80_000));
    assert.ok(host.querySelector("form") === null);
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
      await type(field(host), bad);
      assert.equal(button(host, /^Save$/)!.disabled, true, bad);
    }
  });

  it("conflicts with a save made since editing began, then saves against the reloaded value", async () => {
    const { api, puts, state, elsewhere } = fakeApi();
    const { host, queryClient } = await mount(api);
    await click(host, /^Edit$/);
    await type(field(host), "80");
    elsewhere(60_000);
    await act(async () => {
      await queryClient.invalidateQueries();
      await tick();
    });
    await save(host);
    assert.equal(state.saved, 60_000);
    assert.match(text(host), /changed elsewhere and were reloaded/);
    assert.equal(field(host).value, "60");
    await type(field(host), "70");
    await save(host);
    assert.equal(state.saved, 70_000);
    assert.equal(puts.length, 2);
  });

  it("shows the server's error when a save fails", async () => {
    const { api } = fakeApi();
    api.wolves.updateSettings = async () => {
      throw new V1ClientError("invalid_request", "wolf.yaml has a syntax error", undefined, undefined, 400);
    };
    const { host } = await mount(api);
    await click(host, /^Edit$/);
    await type(field(host), "80");
    await save(host);
    assert.equal(host.querySelector('[role="alert"]')?.textContent, "wolf.yaml has a syntax error");
  });

  it("shows the size without an edit control when settings cannot be written", async () => {
    const { host } = await mount(fakeApi({ editable: false }).api);
    assert.match(text(host), /Compacts at 150k/);
    assert.ok(button(host, /^Edit$/) === undefined);
  });

  it("says so when automatic compaction is off", async () => {
    const { host } = await mount(fakeApi().api, { startAt: undefined as never, waitAt: undefined as never });
    assert.match(text(host), /Automatic compaction is off/);
  });

  it("moves focus into the input on Edit and back to Edit after Save, Cancel and Use default", async () => {
    const { host } = await mount(fakeApi().api);
    const onEdit = () => focused === button(host, /^Edit$/);
    for (const leave of [() => click(host, /^Cancel$/), () => click(host, /^Use default$/), () => save(host)]) {
      await click(host, /^Edit$/);
      assert.ok(focused === field(host), "input focused");
      await type(field(host), "80");
      await leave();
      assert.ok(onEdit(), "Edit focused");
    }
  });

  it("cancels on Escape without the key reaching the page's handlers", async () => {
    const { host } = await mount(fakeApi().api);
    await click(host, /^Edit$/);
    const heard: string[] = [];
    const listener = (e: Event) => void heard.push(e.type);
    document.addEventListener("keydown", listener);
    await act(async () => {
      field(host).dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
      await tick();
    });
    document.removeEventListener("keydown", listener);
    assert.ok(host.querySelector("form") === null);
    assert.deepEqual(heard, []);
    assert.ok(focused === button(host, /^Edit$/), "Edit focused");
  });

  it("reads the range out with the input", async () => {
    const { host } = await mount(fakeApi().api);
    await click(host, /^Edit$/);
    const id = field(host).getAttribute("aria-describedby")!;
    assert.match(document.getElementById(id)!.textContent!, /From 20k to 150k/);
  });

  it("offers no edit while writes are disabled", async () => {
    const connection = createConnectionStore();
    const { host } = await mount(fakeApi().api, {}, connection);
    assert.ok(button(host, /^Edit$/) !== undefined);
    await act(async () => {
      connection.report("fail");
      await tick();
    });
    assert.ok(button(host, /^Edit$/) === undefined);
  });

  it("says the window is too small when no size fits, keeping Use default for a saved one", async () => {
    const { api, puts } = fakeApi({ saved: 90_000 });
    const { host } = await mount(api, { minStartAt: 20_200, maxStartAt: 20_900, startAt: 20_900 });
    assert.match(text(host), /This model's window is too small to set a size\./);
    assert.ok(button(host, /^Edit$/) === undefined);
    await click(host, /^Use default$/);
    assert.deepEqual(puts, written(null));
  });

  it("says a saved size is above what this model allows, without flagging it as a mistake", async () => {
    const { host } = await mount(fakeApi({ saved: 300_000 }).api, { startAt: 150_000, maxStartAt: 150_000 });
    assert.match(text(host), /Set to 300k; this model compacts at 150k\./);
    await click(host, /^Edit$/);
    assert.equal(field(host).value, "300");
    assert.equal(field(host).getAttribute("aria-invalid"), "false");
    assert.equal(button(host, /^Save$/)!.disabled, true);
  });

  it("never accepts an empty size or one below 1", async () => {
    const { host } = await mount(fakeApi().api, { minStartAt: 0 });
    await click(host, /^Edit$/);
    for (const bad of ["", "0", "-1"]) {
      await type(field(host), bad);
      assert.equal(button(host, /^Save$/)!.disabled, true, bad);
    }
  });

  it("after Use default, Edit waits for the reread context instead of starting from the removed size", async () => {
    const { api } = fakeApi({ saved: 90_000 });
    let release!: () => void;
    let reads = 0;
    const threads = {
      getContext: async () => {
        if (reads++ === 0) return { ...context, startAt: 90_000 };
        await new Promise<void>((resolve) => (release = resolve));
        return context;
      },
    } as unknown as ThreadApi;
    const { host } = await mountView(<Thread id="one" threads={threads} />, { hash: "#/", api });
    await click(host, /^Edit$/);
    await click(host, /^Use default$/);
    await click(host, /^Edit$/);
    assert.equal(field(host).value, "");
    await act(async () => {
      release();
      await tick();
    });
    await settle();
    assert.equal(field(host).value, "150");
  });

  it("saves a typed size when the reread after Use default fails", async () => {
    const { api, puts } = fakeApi({ saved: 90_000 });
    let reads = 0;
    const threads = {
      getContext: async () => {
        if (reads++ > 0) throw new Error("offline");
        return { ...context, startAt: 90_000 };
      },
    } as unknown as ThreadApi;
    const { host } = await mountView(<Thread id="one" threads={threads} />, { hash: "#/", api });
    await click(host, /^Edit$/);
    await click(host, /^Use default$/);
    await click(host, /^Edit$/);
    assert.equal(field(host).value, "");
    await type(field(host), "80");
    await save(host);
    assert.deepEqual(puts[1], [{ path: { name: "alpha" }, body: { set: { "compaction.startAt": 80_000 } } }, { ifMatch: "e2" }]);
  });

  it("leaves focus in an outside input when a slow save fails or succeeds", async () => {
    const outside = document.createElement("input");
    try {
      for (const fails of [true, false]) {
        const { api } = fakeApi();
        let finish!: () => void;
        api.wolves.updateSettings = async () => {
          await new Promise<void>((resolve) => (finish = resolve));
          if (fails) throw new V1ClientError("invalid_request", "refused", undefined, undefined, 400);
          return {};
        };
        const { host } = await mount(api);
        await click(host, /^Edit$/);
        await type(field(host), "80");
        await save(host);
        Object.defineProperty(document, "activeElement", { configurable: true, get: () => outside });
        focused = outside;
        await act(async () => {
          finish();
          await tick();
        });
        await settle();
        assert.ok(focused === outside, fails ? "after a failure" : "after a success");
        delete (document as { activeElement?: Element }).activeElement;
        unmountView();
      }
    } finally {
      delete (document as { activeElement?: Element }).activeElement;
    }
  });

  it("puts focus back in the field after a failed save", async () => {
    const { api } = fakeApi();
    api.wolves.updateSettings = async () => {
      throw new V1ClientError("invalid_request", "refused", undefined, undefined, 400);
    };
    const { host } = await mount(api);
    await click(host, /^Edit$/);
    await type(field(host), "80");
    focused = null;
    await save(host);
    assert.ok(focused === field(host), "input focused");
  });

  it("keeps focus on the size line when Use default leaves a too small window with no button", async () => {
    const { host } = await mount(fakeApi({ saved: 90_000 }).api, { minStartAt: 20_200, maxStartAt: 20_900, startAt: 20_900 });
    await click(host, /^Use default$/);
    assert.ok(button(host, /^Use default$/) === undefined);
    assert.match((focused as Element | null)?.textContent ?? "", /^Compacts at /);
  });

  it("words a maximum below 1k as a window too small, with no size quoted for it", async () => {
    for (const maxStartAt of [0, 900]) {
      const { host } = await mount(fakeApi().api, { maxStartAt, startAt: maxStartAt });
      assert.match(text(host), /This model's window is too small to set a size\./);
      assert.doesNotMatch(text(host), /ompacts at/);
      unmountView();
    }
    const { host } = await mount(fakeApi({ saved: 90_000 }).api, { maxStartAt: 0, startAt: 0 });
    assert.match(text(host), /Set to 90k; this model's window is too small to use it\./);
  });

  it("on a conflicting Use default with no field, says to press it again, and drops that once nothing is saved", async () => {
    const { api, elsewhere, state } = fakeApi({ saved: 90_000 });
    const { host, queryClient } = await mount(api, { minStartAt: 20_200, maxStartAt: 20_900, startAt: 20_900 });
    elsewhere(60_000);
    await click(host, /^Use default$/);
    assert.match(host.querySelector('[role="alert"]')!.textContent!, /Press Use default again\./);
    state.etag++;
    state.saved = undefined;
    await act(async () => {
      await queryClient.invalidateQueries();
      await tick();
    });
    await settle();
    assert.ok(host.querySelector('[role="alert"]') === null);
  });

  it("shows the new size in a second thread of the wolf after a save, reading its context once more", async () => {
    const { api } = fakeApi();
    const reads: string[] = [];
    const threads = {
      getContext: async (id: string) => {
        reads.push(id);
        const saved = (await api.wolves.settingsView()).config as { compaction?: { startAt: number } };
        return { ...context, startAt: saved.compaction?.startAt ?? context.startAt };
      },
    } as unknown as ThreadApi;
    const { host } = await mountView(
      <>
        <Thread id="one" threads={threads} />
        <Thread id="two" threads={threads} />
      </>,
      { hash: "#/", api },
    );
    const thread = (id: string) => host.querySelector(`[data-thread="${id}"]`)!;
    assert.deepEqual(reads, ["one", "two"]);
    await click(thread("one"), /^Edit$/);
    await type(field(thread("one")), "80");
    await save(thread("one"));
    await settle();
    assert.match(text(thread("two")), /Compacts at 80k/);
    assert.deepEqual(reads.slice(2).sort(), ["one", "two"]);
  });
});
