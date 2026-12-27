/** Seam: ThreadPage colour picker and accent (TH-12.5): the picker in the header menu writes a palette key, the page paints the thread's colour, the wolf's colour is the fallback. Fake ThreadApi, in a DOM. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installRadixDom } from "../../../testing/radix-dom.ts";

const dom = parseHTML("<html><body></body></html>");
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: FakeResizeObserver,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
});
installRadixDom(dom);
Object.assign(dom.window, { ResizeObserver: FakeResizeObserver, scrollY: 0 });

const { ThreadPage } = await import("./index.ts");
const { ThreadProviders } = await import("../../../testing/thread-providers.tsx");
type Api = Parameters<typeof ThreadPage>[0]["api"];

const tick = () => new Promise((r) => setTimeout(r, 20));
let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const base = {
  id: "howler/f1",
  wolf: "howler",
  kind: "feature",
  title: "Fix the lamp",
  busy: false,
  lastEventId: 3,
  messages: [{ id: "m1", role: "user", text: "please fix it", at: "2026-12-03T09:00:00.000Z" }],
  pendingCards: [],
};
const never = async function* (_id: string, o?: { onState?: (s: "live") => void }) {
  o?.onState?.("live");
  await new Promise(() => {});
};

function fake(color?: string, failUpdate?: string) {
  let state: Record<string, unknown> = { ...base, settings: { tier: "main", autonomy: "ask", ...(color ? { color } : {}) } };
  const writes: unknown[] = [];
  const api: Api = {
    snapshotFirst: false,
    listThreads: async () => [],
    getThread: (async () => state) as unknown as Api["getThread"],
    getThreadFocus: async () => ({ workspace: null, itemId: null }),
    submit: async () => ({ messageId: "m", disposition: "started" }) as never,
    abort: async () => {},
    answerCard: async () => ({}),
    skipCard: async () => ({}),
    watchThread: never as Api["watchThread"],
    update: (async (_id: string, patch: { color?: string | null }) => {
      writes.push(patch);
      if (failUpdate) throw new Error(failUpdate);
      const { color: _c, ...rest } = state.settings as Record<string, unknown>;
      state = { ...state, settings: { ...rest, ...(patch.color ? { color: patch.color } : {}) } };
      return state;
    }) as never,
  };
  return { api, writes };
}

async function show(api: Api, wolfColor?: string): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <ThreadProviders>
        <ThreadPage api={api} id="howler/f1" {...(wolfColor ? { wolfColor } : {})} />
      </ThreadProviders>,
    );
    await tick();
    await tick();
  });
  return host;
}
/** A Radix menu trigger opens on Enter (the menu is portalled to the body); anything else is clicked. */
const openOrClick = (el: HTMLElement) => {
  if (el.getAttribute("aria-haspopup") !== "menu") return el.click();
  const e = new window.Event("keydown", { bubbles: true, cancelable: true });
  Object.assign(e, { key: "Enter" });
  el.dispatchEvent(e);
};
const press = async (el: Element | null) => {
  assert.ok(el, "control missing");
  await act(async () => {
    openOrClick(el as HTMLElement);
    await tick();
    await tick();
  });
};
const accent = (host: ParentNode) => host.querySelector("[data-testid='thread-page']")?.getAttribute("style") ?? "";
const openPicker = async (host: HTMLElement) => {
  await press(host.querySelector("[aria-label='Thread actions']"));
  await press(Array.from(document.body.querySelectorAll("[role='menuitem']")).find((e) => e.textContent === "Colour") ?? null);
};

describe("thread colour", () => {
  it("writes the chosen palette key and paints the page with it", async () => {
    const { api, writes } = fake();
    const host = await show(api);
    await openPicker(host);
    await press(document.body.querySelector("[aria-label='Blue']"));
    assert.deepEqual(writes, [{ color: "blue" }]);
    assert.match(accent(host), /#6cb2f2/);
  });

  it("names teal Lime and writes Automatic as null", async () => {
    const { api, writes } = fake("blue");
    const host = await show(api);
    await openPicker(host);
    assert.ok(document.body.querySelector("[aria-label='Lime']"), "teal is shown as lime");
    assert.equal(document.body.querySelector("[aria-label='Blue']")?.getAttribute("aria-pressed"), "true");
    await press(document.body.querySelector("[aria-label='Automatic']"));
    assert.deepEqual(writes, [{ color: null }]);
  });

  it("paints the colour set on the thread, else the wolf's colour", async () => {
    assert.match(accent(await show(fake("pink").api, "red")), /#f28cc4/);
    act(() => root!.unmount());
    document.body.innerHTML = "";
    assert.match(accent(await show(fake().api, "red")), /#f07178/);
  });

  it("closes the header menu on an outside press and on Esc, but not when Colour opens inside it", async () => {
    const host = await show(fake().api);
    const menu = () => document.body.querySelector("[data-testid='thread-actions-menu']");
    await openPicker(host);
    assert.ok(menu() && document.body.querySelector("[data-testid='color-picker']"), "Colour opens inside the open menu");
    await act(async () => {
      document.body.querySelector("[data-testid='color-picker']")!.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
      await tick();
    });
    assert.ok(menu(), "a press inside keeps it open");
    await act(async () => {
      document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
      await tick();
    });
    assert.equal(menu() === null, true, "outside press closes");
    await press(host.querySelector("[aria-label='Thread actions']"));
    assert.ok(menu());
    await act(async () => {
      const e = new dom.window.Event("keydown", { bubbles: true });
      Object.assign(e, { key: "Escape" });
      document.dispatchEvent(e);
      await tick();
    });
    assert.equal(menu() === null, true, "Esc closes");
  });

  it("shows a failed colour write in plain words", async () => {
    const { api } = fake(undefined, "The wolf is offline");
    const host = await show(api);
    await openPicker(host);
    await press(document.body.querySelector("[aria-label='Blue']"));
    assert.match(host.querySelector("[role='alert']")?.textContent ?? "", /The wolf is offline/);
  });
});
