/** Seam: systems/thread/views ThreadPage: skeleton, transcript, error and not-found states, and the colour variables. Fake ThreadApi, in a DOM. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { useQueryClient } from "@tanstack/react-query";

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
const { hasPagePendingAsk } = await import("../../../shared/thread/page-pending.ts");
const { keys } = await import("../../../shared/query/frame-service.ts");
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
const never = async function* (_id: string, o?: { onState?: (s: "live") => void }) {
  o?.onState?.("live");
  await new Promise(() => {});
};
const apiWith = (getThread: Api["getThread"]): Api => ({
  snapshotFirst: false,
  listThreads: async () => [],
  getThread,
  getThreadFocus: async () => ({ workspace: null, itemId: null }),
  submit: async () => ({ messageId: "m", disposition: "started" }) as never,
  abort: async () => {},
  answerCard: async () => ({}),
  skipCard: async () => ({}),
  watchThread: never as Api["watchThread"],
});

async function show(api: Api, wait = true): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <ThreadProviders>
        <ThreadPage api={api} id="howler/f1" />
      </ThreadProviders>,
    );
    if (wait) await tick();
  });
  return host;
}

describe("thread-page", () => {
  it("publishes a pending paged ask to the bar while the page is open and withdraws it on leaving (TH-01.10)", async () => {
    const paged = {
      callId: "c1",
      threadId: "howler/f1",
      raisedAt: "2026-12-03T09:00:00.000Z",
      card: { tool: "ask", paged: true, steps: [{ fields: ["q"] }], fields: [{ id: "q", kind: "free-text", label: "Why?" }] },
    };
    await show(apiWith(async () => ({ ...detail, pendingCards: [paged] }) as never));
    assert.equal(hasPagePendingAsk("howler", "howler/f1"), true);
    act(() => root!.unmount());
    root = null;
    assert.equal(hasPagePendingAsk("howler", "howler/f1"), false);
  });

  it("reads the context again when the wolf's settings change", async () => {
    let reads = 0;
    const api: Api = {
      ...apiWith(async () => detail as never),
      getContext: async () => {
        reads++;
        return { tokens: 1_000, compactions: { count: 0 }, compacting: false } as never;
      },
    };
    let client!: ReturnType<typeof useQueryClient>;
    const Probe = () => ((client = useQueryClient()), null);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <ThreadProviders>
          <Probe />
          <ThreadPage api={api} id="howler/f1" />
        </ThreadProviders>,
      );
      await tick();
    });
    const key = keys.wolfSettings("howler");
    client.setQueryDefaults(key, { gcTime: Infinity });
    const saved = async (etag: string) =>
      act(async () => {
        client.setQueryData(key, { etag });
        await tick();
      });
    await saved("e1");
    const before = reads;
    await saved("e2");
    assert.equal(reads, before + 1);
    client.clear();
  });

  it("shows a skeleton while loading, then the title and messages", async () => {
    let release!: (d: unknown) => void;
    const host = await show(
      apiWith(() => new Promise((r) => (release = r)) as never),
      false,
    );
    assert.ok(host.querySelector("[data-testid='thread-skeleton']"));
    await act(async () => {
      release(detail);
      await tick();
    });
    assert.ok(host.querySelector("[data-testid='thread-skeleton']") === null);
    assert.match(host.textContent ?? "", /Fix the lamp/);
    assert.match(host.textContent ?? "", /please fix it/);
  });

  it("shows a plain error with Retry when the thread cannot be read", async () => {
    const host = await show(
      apiWith(async () => {
        throw new Error("hub unreachable");
      }),
    );
    const alert = host.querySelector("[role='alert']")?.textContent ?? "";
    assert.match(alert, /Could not load this thread/);
    assert.match(alert, /Retry/);
    assert.doesNotMatch(alert, /hub unreachable/);
  });

  it("says the thread was not found on a 404", async () => {
    const host = await show(
      apiWith(async () => {
        throw Object.assign(new Error("gone"), { status: 404 });
      }),
    );
    assert.match(host.textContent ?? "", /Thread not found/);
  });

  it("opens on the newest page and reaches back to the compaction, drawing its divider and keeping the page's messages (TH-10.4)", async () => {
    const at = "2026-12-03T09:00:00.000Z";
    const newest = {
      ...detail,
      hasMore: true,
      cursor: "m2",
      messages: [
        { id: "m2", role: "user", text: "now", at },
        { id: "m3", role: "assistant", text: "hello", at },
      ],
    };
    const older = {
      ...detail,
      hasMore: false,
      messages: [{ id: "m1", role: "assistant", text: "", at, compaction: { summary: "We fixed the lamp.", reason: "context full" } }],
    };
    const asked: unknown[] = [];
    const host = await show(
      apiWith(async (_id, o) => {
        asked.push(o);
        return (o?.before ? older : newest) as never;
      }),
    );
    assert.deepEqual(asked.slice(0, 2), [{ limit: 25 }, { limit: 25, before: "m2" }]);
    assert.match(host.querySelector("[data-testid='compaction-divider']")?.textContent ?? "", /Earlier conversation was summarised \(context full\)/);
    assert.match(host.textContent ?? "", /hello/);
    assert.ok(host.querySelector("[data-testid='load-earlier']") === null); // nothing more
  });

  it("follows the page's top offset when a shell banner before it appears and goes away", async () => {
    const host = await show(apiWith(async () => detail as never));
    const page = host.querySelector("[data-testid='thread-page']") as HTMLElement;
    const banner = document.createElement("div");
    page.getBoundingClientRect = () => ({ top: banner.parentNode ? 45 : 0 }) as DOMRect;
    await act(async () => {
      host.parentElement!.insertBefore(banner, host);
      await tick();
    });
    assert.equal(page.style.getPropertyValue("--thread-top"), "45px");
    await act(async () => {
      banner.remove(); // body did not resize
      await tick();
    });
    assert.equal(page.style.getPropertyValue("--thread-top"), "0px");
  });

  it("re-reads the top offset once a second for a move nothing announces, and not while the window is away", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const doc = document as unknown as { hasFocus?: () => boolean };
    let top = 0;
    try {
      const host = await show(apiWith(async () => detail as never));
      const page = host.querySelector("[data-testid='thread-page']") as HTMLElement;
      page.getBoundingClientRect = () => ({ top }) as DOMRect;
      const after = async (px: number) => {
        top = px;
        await act(async () => mock.timers.tick(1000));
        return page.style.getPropertyValue("--thread-top");
      };
      assert.equal(await after(30), "30px");
      await act(async () => {
        doc.hasFocus = () => false;
        window.dispatchEvent(new dom.window.Event("blur"));
      });
      assert.equal(await after(60), "30px");
    } finally {
      act(() => root!.unmount());
      root = null;
      delete doc.hasFocus;
      mock.timers.reset();
    }
  });

  it("asks for no animation frame while the thread is at rest", async () => {
    let frames = 0;
    const g = globalThis as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
    const prev = [g.requestAnimationFrame, g.cancelAnimationFrame];
    g.requestAnimationFrame = (fn: () => void) => (frames++, setTimeout(fn, 1));
    g.cancelAnimationFrame = clearTimeout;
    try {
      await show(apiWith(async () => detail as never));
      await act(async () => void (await tick()));
      frames = 0;
      await act(async () => void (await tick()));
      assert.equal(frames, 0);
    } finally {
      act(() => root!.unmount());
      root = null;
      [g.requestAnimationFrame, g.cancelAnimationFrame] = prev;
    }
  });

  it("sets the colour variables on mount and clears them on unmount", async () => {
    const host = await show(apiWith(async () => detail as never));
    const page = host.querySelector("[data-testid='thread-page']") as HTMLElement;
    assert.match(page.style.getPropertyValue("--thread-accent"), /^#[0-9a-f]{6}$/i);
    assert.match(document.documentElement.style.getPropertyValue("--wp-canvas-bg"), /5%/);
    act(() => root!.unmount());
    root = null;
    assert.equal(document.documentElement.style.getPropertyValue("--wp-canvas-bg"), "");
  });

  it("clears the page's drop highlight when the drag ends or leaves the window, with no drop reaching the page", async () => {
    const host = await show(apiWith(async () => detail as never));
    const page = host.querySelector("[data-testid='thread-page']")!;
    const fire = (type: string, target: EventTarget) => {
      const e = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], files: [] } });
      Object.defineProperty(e, "relatedTarget", { value: null });
      return act(async () => void target.dispatchEvent(e));
    };
    await fire("dragenter", document.body);
    await fire("dragenter", host);
    assert.equal(page.getAttribute("data-dragging"), "true");
    await fire("dragend", host);
    assert.equal(page.getAttribute("data-dragging"), null);
    await fire("dragenter", document.body);
    await fire("dragleave", host);
    assert.equal(page.getAttribute("data-dragging"), null);
  });
});
