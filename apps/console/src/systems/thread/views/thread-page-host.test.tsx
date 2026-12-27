/** Seam: ThreadPageHost / useThreadPageEffects: a kept (hidden) thread page touches nothing outside itself, and shows again at once. Fake ThreadApi, in a DOM. */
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
Object.assign(dom.window, { ResizeObserver: FakeResizeObserver, scrollY: 0, innerWidth: 1200 });

const { ThreadPageHost } = await import("./thread-page-host.tsx");
const { useThreadPageEffects } = await import("./use-thread-page-effects.ts");
const { ThreadProviders } = await import("../../../testing/thread-providers.tsx");
const { hasPagePendingAsk } = await import("../../../shared/thread/page-pending.ts");
const { getViewerState, resetViewerCache } = await import("../../../shared/viewer/viewer-store.ts");
const { sessionEntry } = await import("../model/session-registry.ts");
type Api = Parameters<typeof ThreadPageHost>[0]["api"];

const tick = () => new Promise((r) => setTimeout(r, 20));
let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  resetViewerCache();
});

const paged = (id: string) => ({
  callId: `c-${id}`,
  threadId: id,
  raisedAt: "2026-12-03T09:00:00.000Z",
  card: { tool: "ask", paged: true, steps: [{ fields: ["q"] }], fields: [{ id: "q", kind: "free-text", label: "Why?" }] },
});
const detailOf = (id: string) => ({
  id,
  wolf: "howler",
  kind: "feature",
  title: `Thread ${id}`,
  busy: false,
  lastEventId: 3,
  messages: [{ id: `m-${id}`, role: "user", text: `hello ${id}`, at: "2026-12-03T09:00:00.000Z" }],
  pendingCards: [paged(id)],
});
const never = async function* (_id: string, o?: { onState?: (s: "live") => void }) {
  o?.onState?.("live");
  await new Promise(() => {});
};
const api: Api = {
  snapshotFirst: false,
  listThreads: async () => [],
  getThread: async (id: string) => detailOf(id) as never,
  getThreadFocus: async () => ({ workspace: null, itemId: null }),
  submit: async () => ({ messageId: "m", disposition: "started" }) as never,
  abort: async () => {},
  answerCard: async () => ({}),
  skipCard: async () => ({}),
  watchThread: never as Api["watchThread"],
};

describe("kept thread pages", () => {
  it("a page left behind withdraws its bar badge and tint, and comes back at once without a skeleton, on the same session", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const show = async (id: string) => {
      await act(async () => {
        root!.render(
          <ThreadProviders>
            <ThreadPageHost api={api} id={id} hash="" />
          </ThreadProviders>,
        );
        await tick();
      });
    };
    await show("howler/a");
    const sessionA = sessionEntry(api, "howler/a").session;
    assert.equal(hasPagePendingAsk("howler", "howler/a"), true);
    await show("howler/b");
    assert.equal(hasPagePendingAsk("howler", "howler/a"), false, "the hidden page's badge is withdrawn");
    assert.equal(hasPagePendingAsk("howler", "howler/b"), true);
    assert.equal(host.querySelectorAll("[data-testid='thread-page']").length, 2, "the left page stays mounted");
    await act(async () => {
      root!.render(
        <ThreadProviders>
          <ThreadPageHost api={api} id="howler/a" hash="" />
        </ThreadProviders>,
      );
    });
    assert.equal(host.querySelector("[data-testid='thread-skeleton']"), null, "no skeleton on the first frame of the revisit");
    assert.match(host.textContent ?? "", /hello howler\/a/);
    assert.equal(sessionEntry(api, "howler/a").session, sessionA);
    assert.equal(hasPagePendingAsk("howler", "howler/a"), true, "badge returns on reveal");
    assert.equal(hasPagePendingAsk("howler", "howler/b"), false);
  });
});

describe("useThreadPageEffects while hidden", () => {
  const view = { type: "view", objectId: "o1", rev: 1, data: { kind: "work", id: "w1" } } as never;
  function Probe({ active, blocks, status }: { active: boolean; blocks: never[]; status: string }) {
    useThreadPageEffects({
      id: "howler/t",
      active,
      canvasBg: "red",
      blocks,
      messages: [],
      status,
      wolf: "howler",
      boundTask: undefined,
      taskHidden: false,
      pagedPending: true,
      onTaskPinApplied: () => {},
    });
    return null;
  }
  const mount = async (props: { active: boolean; blocks: never[]; status: string }) => {
    if (!root) {
      const h = document.createElement("div");
      document.body.appendChild(h);
      root = createRoot(h);
    }
    await act(async () => root!.render(<Probe {...props} />));
  };

  const cmdT = () => {
    const e = Object.assign(new dom.window.Event("keydown", { cancelable: true }), { key: "t", metaKey: true });
    document.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it("sets no tint, badge or key handler while hidden, and a show_view in the page does not open the viewer on reveal", async () => {
    await mount({ active: false, blocks: [], status: "streaming" });
    await mount({ active: false, blocks: [view], status: "streaming" });
    assert.equal(document.documentElement.style.getPropertyValue("--wp-canvas-bg"), "");
    assert.equal(hasPagePendingAsk("howler", "howler/t"), false);
    assert.equal(cmdT(), false, "⌘T does nothing on a hidden page");
    await mount({ active: true, blocks: [view], status: "streaming" });
    assert.equal(getViewerState("howler", "howler/t").stack.length, 0, "the arrival was seen while hidden: revealing does not replay it");
    assert.equal(document.documentElement.style.getPropertyValue("--wp-canvas-bg"), "red");
    assert.equal(hasPagePendingAsk("howler", "howler/t"), true);
    assert.equal(cmdT(), true, "⌘T works once shown");
  });
});

describe("ThreadPageHost keeping", () => {
  const mountHost = async (render: (id: string | null) => React.ReactNode) => {
    const h = document.createElement("div");
    document.body.appendChild(h);
    root = createRoot(h);
    const show = async (id: string | null) => {
      await act(async () => {
        root!.render(<ThreadProviders>{render(id)}</ThreadProviders>);
        await tick();
      });
    };
    return { h, show };
  };
  const pages = (h: HTMLElement) => h.querySelectorAll("[data-testid='thread-page']").length;

  it("keeps the views through the thread list (no id), and brings one back at once", async () => {
    const { h, show } = await mountHost((id) => <ThreadPageHost api={api} id={id} hash="" />);
    await show("howler/a");
    await show(null);
    assert.equal(pages(h), 1, "the view stays mounted while the list shows");
    await act(async () => {
      root!.render(
        <ThreadProviders>
          <ThreadPageHost api={api} id="howler/a" hash="" />
        </ThreadProviders>,
      );
    });
    assert.equal(h.querySelector("[data-testid='thread-skeleton']"), null);
    assert.match(h.textContent ?? "", /hello howler\/a/);
  });

  it("stops keeping a missing thread, and keeps it again once that id is opened after it exists", async () => {
    let exists = false;
    const flaky: Api = {
      ...api,
      getThread: async (id: string) => {
        if (id === "howler/m" && !exists) throw Object.assign(new Error("gone"), { status: 404 });
        return detailOf(id) as never;
      },
    };
    const { h, show } = await mountHost((id) => <ThreadPageHost api={flaky} id={id} hash="" />);
    await show("howler/a");
    await show("howler/m");
    await show("howler/b");
    assert.equal(pages(h), 2, "the missing thread is not kept");
    exists = true;
    await show("howler/m");
    await show("howler/a");
    assert.equal(pages(h), 3, "the recreated id is kept like any other");
  });

  // A thread whose stream the test drives: `arrive` adds a view message to the thread and sends the object-upsert event down the open stream.
  const streamed = () => {
    const views: unknown[] = [];
    let push: ((e: unknown) => void) | null = null;
    const a: Api = {
      ...api,
      getThread: async (id: string) => {
        const d = detailOf(id) as { messages: unknown[] };
        return (
          id === "howler/a"
            ? {
                ...d,
                busy: views.length > 0,
                messages: [
                  ...d.messages,
                  ...views.map((v, i) => ({ id: `mv${i}`, role: "assistant", text: `look ${i}`, objects: [v], at: "2026-12-03T09:01:00.000Z" })),
                ],
              }
            : d
        ) as never;
      },
      watchThread: async function* (id: string, o?: { signal?: AbortSignal; onState?: (s: "live") => void }) {
        o?.onState?.("live");
        const q: unknown[] = [];
        let wake: (() => void) | null = null;
        push = (e) => {
          q.push(e);
          wake?.();
        };
        o?.signal?.addEventListener("abort", () => wake?.());
        while (!o?.signal?.aborted) {
          if (q.length) yield q.shift() as never;
          else
            await new Promise<void>((r) => {
              wake = r;
            });
        }
      } as Api["watchThread"],
    };
    const arrive = async (n: number) => {
      views.push({ objectId: `o${n}`, type: "view", rev: 1, data: { kind: "work", id: `w${n}` } });
      await act(async () => {
        push?.({ id: 10 + n, threadId: "howler/a", at: "2026-12-03T09:01:00.000Z", actor: "wolf", type: "object-upsert" });
        await new Promise((r) => setTimeout(r, 400));
      });
    };
    return { a, arrive };
  };

  it("shows a show_view that streamed in while the view was hidden, without opening the viewer on reveal", async () => {
    const { a, arrive } = streamed();
    const { h, show } = await mountHost((id) => <ThreadPageHost api={a} id={id} hash="" />);
    await show("howler/a");
    await show("howler/b");
    await arrive(1); // the open stream of a is released while hidden: this only changes what a refetch returns
    await show("howler/a");
    await act(async () => {
      await tick();
    });
    assert.match(h.textContent ?? "", /look 0/, "the arrival is in the transcript");
    assert.equal(getViewerState("howler", "howler/a").stack.length, 0);
  });

  it("opens a show_view that streams in after the catch-up window ends (the connection never dropped)", async () => {
    const { a, arrive } = streamed();
    const { show } = await mountHost((id) => <ThreadPageHost api={a} id={id} hash="" catchUpMs={50} />);
    await show("howler/a");
    await show("howler/b");
    await show("howler/a");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    await arrive(2);
    assert.equal(getViewerState("howler", "howler/a").stack.length, 1);
  });

  it("does not open the viewer for a show_view streamed within the catch-up window after a reveal", async () => {
    const { a, arrive } = streamed();
    const { show } = await mountHost((id) => <ThreadPageHost api={a} id={id} hash="" catchUpMs={3000} />);
    await show("howler/a");
    await show("howler/b");
    await show("howler/a");
    await arrive(3);
    assert.equal(getViewerState("howler", "howler/a").stack.length, 0, "documented trade-off: inside the window it counts as catch-up");
  });

  it("re-arms the catch-up window on a second reveal after a re-hide inside the window", async () => {
    const { a, arrive } = streamed();
    const { show } = await mountHost((id) => <ThreadPageHost api={a} id={id} hash="" catchUpMs={1200} />);
    await show("howler/a");
    await show("howler/b");
    await show("howler/a");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    await show("howler/b");
    await show("howler/a");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    await arrive(4);
    assert.equal(getViewerState("howler", "howler/a").stack.length, 0, "the second reveal starts a new window");
  });

  it("keeps nothing mounted on the list when the cap is 1", async () => {
    (globalThis as Record<string, unknown>).localStorage = { getItem: () => "1" };
    try {
      const { h, show } = await mountHost((id) => <ThreadPageHost api={api} id={id} hash="" />);
      await show("howler/a");
      await show(null);
      assert.equal(pages(h), 0);
    } finally {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  });
});
