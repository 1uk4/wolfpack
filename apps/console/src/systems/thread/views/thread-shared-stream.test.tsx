/** Seam: systems/thread/views ThreadPage + useSharedThreadSession: a pane and a second view of the same thread open ONE stream. Fake ThreadApi, in a DOM. */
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
Object.assign(dom.window, { ResizeObserver: FakeResizeObserver, scrollY: 0 });

const { ThreadPage } = await import("./index.ts");
const { ThreadProviders } = await import("../../../testing/thread-providers.tsx");
const { useSharedThreadSession } = await import("../model/session.ts");
type Api = Parameters<typeof ThreadPage>[0]["api"];

const tick = () => new Promise((r) => setTimeout(r, 20));
let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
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

function fakeApi() {
  const watch = { opened: 0, closed: 0 };
  const api = {
    snapshotFirst: false,
    listThreads: async () => [],
    getThread: async () => detail,
    getThreadFocus: async () => ({ workspace: null, itemId: null }),
    submit: async () => ({ messageId: "m", disposition: "started" }),
    abort: async () => {},
    answerCard: async () => ({}),
    skipCard: async () => ({}),
    watchThread: async function* (_id: string, o?: { signal?: AbortSignal; onState?: (s: "live") => void }) {
      watch.opened += 1;
      o?.onState?.("live");
      await new Promise<void>((resolve) => {
        if (o?.signal?.aborted) return resolve();
        o?.signal?.addEventListener("abort", () => resolve());
      });
      watch.closed += 1;
    },
  };
  return { api: api as unknown as Api, watch };
}

function Second({ api }: { api: Api }) {
  const { snapshot } = useSharedThreadSession(api, "howler/f1");
  return <p data-testid="second">{snapshot.messages.length} messages</p>;
}

describe("shared thread stream", () => {
  it("a thread pane and a second view of the same thread open one stream, and it closes when both are gone", async () => {
    const { api, watch } = fakeApi();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <ThreadProviders>
          <>
            <ThreadPage api={api} id="howler/f1" />
            <Second api={api} />
          </>
        </ThreadProviders>,
      );
      await tick();
    });
    assert.equal(watch.opened, 1);
    assert.match(host.textContent ?? "", /please fix it/);
    assert.match(host.querySelector("[data-testid='second']")?.textContent ?? "", /1 messages/);
    await act(async () => {
      root!.render(
        <ThreadProviders>
          <>
            {null}
            <Second api={api} />
          </>
        </ThreadProviders>,
      );
      await tick();
    });
    assert.equal(watch.closed, 0); // the second view still holds it
    await act(async () => {
      root!.render(
        <ThreadProviders>
          <></>
        </ThreadProviders>,
      );
      await tick();
    });
    assert.equal(watch.closed, 1);
  });
});
