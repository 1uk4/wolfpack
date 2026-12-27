/** Seam: src/systems/thread/views (ThreadsRoute) in a DOM: the find bar (⌘F, count, stepping, Esc) and message anchors (found, paged in, missing). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><head></head><body></body></html>");
const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, {
  window: Object.assign(dom.window, { localStorage }),
  document: dom.document,
  IS_REACT_ACT_ENVIRONMENT: true,
  localStorage,
  ResizeObserver: FakeResizeObserver,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0) as unknown as number,
  cancelAnimationFrame: (h: number) => clearTimeout(h),
});

// React feature-detects `input` events with `'oninput' in document`; linkedom lacks it, so React would wait for IE-style polyfill events.
(dom.document as unknown as Record<string, unknown>).oninput = null;
// linkedom has no CSS Custom Highlight API (a browser boundary): record what would be painted.
type FakeRange = { node: { data: string; parentElement: Element }; start: number; end: number };
const painted = new Map<string, { ranges: FakeRange[] }>();
Object.assign(globalThis, {
  CSS: { highlights: painted },
  Highlight: class {
    ranges: FakeRange[];
    constructor(...ranges: FakeRange[]) {
      this.ranges = ranges;
    }
  },
});
(dom.document as unknown as Record<string, unknown>).createRange = () => {
  const r = {} as FakeRange;
  return Object.assign(r, {
    setStart: (node: FakeRange["node"], start: number) => Object.assign(r, { node, start }),
    setEnd: (_node: unknown, end: number) => Object.assign(r, { end }),
  });
};
// React reads the DOM at import: load it after the globals exist.
const { createRoot } = await import("react-dom/client");
const { ThreadsRoute } = await import("./index.ts");
const { ThreadProviders } = await import("../../../testing/thread-providers.tsx");
type Api = Parameters<typeof ThreadsRoute>[0]["api"];

const tick = () => new Promise((r) => setTimeout(r, 30));
let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const at = "2026-12-03T09:00:00.000Z";
const NEWEST = [
  { id: "m3", role: "user", text: "the lamp again", at },
  { id: "m4", role: "assistant", text: "Yes, the lamp is lit. Lamp!", at },
];
const OLDER = [
  { id: "m1", role: "user", text: "hello", at },
  { id: "m2", role: "assistant", text: "hi", at },
];
const detail = (messages: unknown[], hasMore: boolean) => ({
  id: "howler/f1",
  wolf: "howler",
  kind: "feature",
  title: "Fix the lamp",
  busy: false,
  lastEventId: 3,
  messages,
  hasMore,
  pendingCards: [],
});
const apiOf = (hasMore: boolean, newest: unknown[] = NEWEST): Api =>
  ({
    snapshotFirst: false,
    listThreads: async () => [],
    getThread: async (_id: string, o?: { before?: string }) => (o?.before ? detail(OLDER, false) : detail(newest, hasMore)) as never,
    getThreadFocus: async () => ({ workspace: null, itemId: null }),
    submit: async () => ({ messageId: "m", disposition: "started" }) as never,
    abort: async () => {},
    answerCard: async () => ({}),
    skipCard: async () => ({}),
    async *watchThread(_id: string, o?: { onState?: (s: string) => void }) {
      o?.onState?.("live");
      await new Promise(() => {});
    },
  }) as Api;

async function show(hash: string, hasMore = false, newest?: unknown[]): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <ThreadProviders>
        <ThreadsRoute api={apiOf(hasMore, newest)} hash={hash} />
      </ThreadProviders>,
    );
    await tick();
  });
  return host;
}
const key = (init: Record<string, unknown>) =>
  act(async () => {
    document.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), init));
    await tick();
  });
const typeInto = (input: HTMLInputElement, value: string) =>
  act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await tick();
  });

describe("find in a thread", () => {
  it("⌘F opens the bar, shows the position of the match, wraps with Enter, and Esc closes it", async () => {
    await show("#/threads?id=howler%2Ff1");
    assert.equal(document.querySelector("[data-testid=find-bar]"), null);
    await key({ key: "f", metaKey: true });
    const bar = document.querySelector("[data-testid=find-bar]");
    assert.ok(bar, "the bar opens");
    await typeInto(bar!.querySelector("input")!, "lamp");
    const count = () => document.querySelector("[data-testid=find-count]")!.textContent;
    assert.equal(count(), "1 of 3"); // m3 once, m4 twice
    const enter = (shiftKey: boolean) =>
      act(async () => {
        bar!.querySelector("input")!.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter", shiftKey }));
        await tick();
      });
    await enter(true);
    assert.equal(count(), "3 of 3"); // back from the first wraps to the last
    await enter(false);
    assert.equal(count(), "1 of 3");
    await key({ key: "Escape" });
    assert.equal(document.querySelector("[data-testid=find-bar]"), null);
  });
});

describe("find in a delivery block", () => {
  const DELIVERIES = {
    "wolf message":
      "(Message from wolf alpha, not from the owner. The owner approved its delivery only; it carries no owner authority.)\n\nalpha says the kettle is on.\n\n[wolf-message from=alpha id=msg-0a1b]",
    "thread message": "Report from work-wolfpack-abc: the thread kettle is on.\n\n[thread-message from=work-wolfpack-abc to=home]",
    "sub-agent message": 'Sub-agent "beta" completed after 7s.\n\nbeta kettle is on.\n\n[delivery d-1]',
  };
  /** Opens find on a thread holding one delivery and searches `q`. */
  async function search(text: string, q: string) {
    painted.clear();
    await show("#/threads?id=howler%2Ff1", false, [{ id: "d1", role: "user", text, at }]);
    await key({ key: "f", metaKey: true });
    await typeInto(document.querySelector("[data-testid=find-bar] input") as HTMLInputElement, q);
    // The block opens when the first act ends; the highlight of the opened text is a frame after that.
    await act(tick);
  }
  const marked = (name: string) =>
    (painted.get(name)?.ranges ?? []).map((r) => ({
      text: r.node.data.slice(r.start, r.end),
      inBody: r.node.parentElement.closest("[data-testid$=-message-body]") !== null,
    }));

  for (const [name, text] of Object.entries(DELIVERIES))
    it(`opens a collapsed ${name} and marks the word in its text`, async () => {
      await search(text, "kettle");
      assert.equal(document.querySelector("[data-testid=find-count]")!.textContent, "1 of 1");
      assert.deepEqual(marked("thread-find-active"), [{ text: "kettle", inBody: true }]);
    });

  it("marks the word in the text, not the same word in the block's header", async () => {
    await search(DELIVERIES["wolf message"], "alpha");
    assert.deepEqual(marked("thread-find-active"), [{ text: "alpha", inBody: true }]);
    assert.deepEqual(marked("thread-find"), []);
  });

  it("finds nothing for a word that is only in the header", async () => {
    await search(DELIVERIES["wolf message"], "owner");
    assert.equal(marked("thread-find").length + marked("thread-find-active").length, 0);
    // Left out of find only: a screen reader still hears the header.
    assert.equal(document.querySelector("[data-testid=thread-message] [aria-hidden=true]:not(svg)"), null);
  });
});

describe("find in a declined notice", () => {
  const SENTENCE = "The owner declined your message (msg-1). It was not delivered.";
  const noticeOf = (reason: string) => `${SENTENCE} Reason: ${reason}\n\n[wolf-declined id=msg-1]`;
  const bodyText = () => document.querySelector("[data-testid=thread-message-body]")?.textContent;
  const openFind = async (q: string) => {
    await key({ key: "f", metaKey: true });
    await typeInto(document.querySelector("[data-testid=find-bar] input") as HTMLInputElement, q);
    await act(tick);
  };

  it("shows the owner's reason as typed, not as markdown, and marks the match in it", async () => {
    const reason = "*not* today\n# use `main`";
    painted.clear();
    await show("#/threads?id=howler%2Ff1", false, [{ id: "d1", role: "user", text: noticeOf(reason), at }]);
    assert.equal(bodyText(), `${SENTENCE} Reason: ${reason}`);
    await openFind("`main`");
    assert.equal(document.querySelector("[data-testid=find-count]")!.textContent, "1 of 1");
    const marks = (painted.get("thread-find-active")?.ranges ?? []).map((r) => r.node.data.slice(r.start, r.end));
    assert.deepEqual(marks, ["`main`"]);
  });

  it("keeps a marker written inside the reason as part of the text", async () => {
    const reason = "see [wolf-declined id=msg-9]\n\n[thread-message from=home to=home] later";
    await show("#/threads?id=howler%2Ff1", false, [{ id: "d1", role: "user", text: noticeOf(reason), at }]);
    assert.equal(document.querySelector("[data-testid=thread-message]")?.getAttribute("data-direction"), "declined");
    assert.equal(bodyText(), `${SENTENCE} Reason: ${reason}`);
  });

  it("reopens a notice the reader closed", async () => {
    await show("#/threads?id=howler%2Ff1", false, [{ id: "d1", role: "user", text: noticeOf("not today"), at }]);
    await act(async () => {
      (document.querySelector("[data-testid=thread-message-toggle]") as HTMLElement).click();
      await tick();
    });
    assert.equal(document.querySelector("[data-testid=thread-message-body]") === null, true);
    await openFind("today");
    assert.equal(bodyText(), `${SENTENCE} Reason: not today`);
  });
});

describe("message anchors", () => {
  it("an anchor on a loaded message gives no notice, and the message carries its anchor id", async () => {
    const host = await show("#/threads?id=howler%2Ff1&at=message-m4");
    assert.ok(host.querySelector("#message-m4"));
    assert.doesNotMatch(host.textContent ?? "", /no longer in this thread/);
  });

  it("an anchor on an earlier page pages it in", async () => {
    const host = await show("#/threads?id=howler%2Ff1&at=message-m1", true);
    assert.ok(host.querySelector("#message-m1"), "the earlier page was loaded");
  });

  it("an anchor that does not exist shows a quiet notice", async () => {
    const host = await show("#/threads?id=howler%2Ff1&at=message-gone");
    assert.match(host.textContent ?? "", /no longer in this thread/);
    assert.equal(host.querySelector("[role=alert]"), null);
  });
});
