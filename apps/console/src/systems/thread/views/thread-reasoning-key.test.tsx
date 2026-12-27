/** Seam: ThreadPage ⌘T / Ctrl+T opens and closes every reasoning block while the page is mounted, and only then. Fake ThreadApi with a live thinking stream, in a DOM. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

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
Object.assign(globalThis, {
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (h: number) => clearTimeout(h),
});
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

const detail = {
  id: "howler/f1",
  wolf: "howler",
  kind: "feature",
  title: "Fix the lamp",
  busy: false,
  lastEventId: 3,
  messages: [{ id: "m1", role: "user", text: "please fix it", at: "2026-12-03T09:00:00.000Z" }],
  pendingCards: [],
};
const env = (id: number) => ({ id, threadId: "howler/f1", at: "2026-12-03T09:00:01.000Z", actor: "wolf" });
const thinking = async function* (_id: string, o?: { onState?: (s: "live") => void }) {
  o?.onState?.("live");
  yield { ...env(4), type: "turn-start", turnId: "a" } as never;
  yield { ...env(5), type: "thinking-delta", turnId: "a", text: "weighing the wiring" } as never;
  await new Promise(() => {});
};
const api: Api = {
  snapshotFirst: false,
  listThreads: async () => [],
  getThread: (async () => detail) as unknown as Api["getThread"],
  getThreadFocus: async () => ({ workspace: null, itemId: null }),
  submit: async () => ({ messageId: "m", disposition: "started" }) as never,
  abort: async () => {},
  answerCard: async () => ({}),
  skipCard: async () => ({}),
  watchThread: thinking as Api["watchThread"],
};

const key = async (init: { key: string; metaKey?: boolean; ctrlKey?: boolean }) => {
  // linkedom has no KeyboardEvent: a plain event carrying the key fields is what the handler reads.
  const e = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), init);
  await act(async () => {
    document.dispatchEvent(e);
    await tick();
  });
};

describe("reasoning toggle key", () => {
  it("opens every reasoning block on ⌘T, closes them on Ctrl+T, and ignores a bare T", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <ThreadProviders>
          <ThreadPage api={api} id="howler/f1" />
        </ThreadProviders>,
      );
      await tick();
      await tick();
    });
    const shown = () => (host.textContent ?? "").includes("weighing the wiring");
    assert.equal(shown(), false, "collapsed by default");
    await key({ key: "t" });
    assert.equal(shown(), false);
    await key({ key: "t", metaKey: true });
    assert.equal(shown(), true);
    await key({ key: "t", ctrlKey: true });
    assert.equal(shown(), false);
  });

  it("does nothing once the page is gone", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <ThreadProviders>
          <ThreadPage api={api} id="howler/f1" />
        </ThreadProviders>,
      );
      await tick();
      await tick();
    });
    await act(async () => {
      root!.unmount();
    });
    root = null;
    let blocked = false;
    const probe = (e: Event) => {
      blocked = e.defaultPrevented;
    };
    document.addEventListener("keydown", probe);
    await key({ key: "t", metaKey: true });
    document.removeEventListener("keydown", probe);
    assert.equal(blocked, false, "the key is left to the browser");
  });
});
