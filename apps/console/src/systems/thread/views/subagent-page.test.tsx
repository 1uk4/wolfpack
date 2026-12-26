/** Seam: ThreadPage sub-agent strip and modal (TH-19.1, 19.5, 19.10): rows for active children, the child's read-only transcript in a dialog. Fake ThreadApi, in a DOM. */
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
type Api = Parameters<typeof ThreadPage>[0]["api"];

const tick = () => new Promise((r) => setTimeout(r, 20));
let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const at = "2026-12-03T09:00:00.000Z";
const parent = {
  id: "howler/f1",
  wolf: "howler",
  kind: "feature",
  title: "Fix the lamp",
  busy: false,
  lastEventId: 3,
  messages: [{ id: "m1", role: "user", text: "please fix it", at }],
  pendingCards: [],
};
const childDetail = {
  id: "howler/sub-1",
  wolf: "howler",
  kind: "subagent",
  title: "Wire check",
  busy: false,
  lastEventId: 1,
  messages: [
    { id: "c1", role: "user", text: "check the wiring", at },
    { id: "c2", role: "assistant", text: "Wiring is fine.", at },
  ],
  pendingCards: [],
};
const kid = (id: string, title: string, state: string, extra: object = {}) => ({
  id,
  wolf: "howler",
  kind: "subagent",
  title,
  parentThreadId: "howler/f1",
  state,
  startedAt: at,
  ...extra,
});

const never = async function* (_id: string, o?: { onState?: (s: "live") => void }) {
  o?.onState?.("live");
  await new Promise(() => {});
};
const apiWith = (children: unknown[] | null): Api => ({
  snapshotFirst: false,
  listThreads: async () => [],
  getThread: (async (id: string) => (id === "howler/sub-1" ? childDetail : parent)) as Api["getThread"],
  getThreadFocus: async () => ({ workspace: null, itemId: null }),
  submit: async () => ({ messageId: "m", disposition: "started" }) as never,
  abort: async () => {},
  answerCard: async () => ({}),
  skipCard: async () => ({}),
  watchThread: never as Api["watchThread"],
  ...(children ? { listChildren: async () => children as never } : {}),
});

async function show(api: Api): Promise<HTMLElement> {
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
    await tick();
  });
  return host;
}

describe("sub-agents on the thread page", () => {
  it("renders no sub-agent strip while children are running or queued", async () => {
    const host = await show(apiWith([kid("howler/sub-1", "Wire check", "running"), kid("howler/sub-2", "Paint", "queued", { queuePosition: 2 })]));
    for (let i = 0; i < 5; i++)
      await act(async () => {
        await tick();
      });
    assert.equal(host.querySelector("[data-testid='subagent-strip']") === null && host.querySelector("[data-testid='subagent-row']") === null, true);
    assert.doesNotMatch(host.textContent ?? "", /Wire check|Paint/);
  });

  it("a delivery's title opens its child's transcript read-only in a dialog, with a resume field for a finished child, and closes it again", async () => {
    const delivery = { id: "m2", role: "user", text: 'Sub-agent "Wire check" completed after 7s\n\nWiring is fine.\n\n[delivery d1]', at };
    const api = {
      ...apiWith([kid("howler/sub-1", "Wire check", "done", { finishedAt: at })]),
      getThread: (async (id: string) => (id === "howler/sub-1" ? childDetail : { ...parent, messages: [...parent.messages, delivery] })) as Api["getThread"],
    };
    const host = await show(api);
    for (let i = 0; i < 40 && !host.querySelector("[data-testid='subagent-message-title']"); i++)
      await act(async () => {
        await tick();
      });
    await act(async () => {
      (host.querySelector("[data-testid='subagent-message-title']") as HTMLElement).click();
      await tick();
      await tick();
    });
    const dialog = document.querySelector("[role='dialog']") as HTMLElement;
    assert.match(dialog.textContent ?? "", /check the wiring/);
    assert.match(dialog.textContent ?? "", /Wiring is fine\./);
    // The header is indented like the body (OverlayHeader pulls itself to the window edge with -ml-4), and a Bot icon leads the name.
    const header = dialog.querySelector("[data-testid='subagent-header']") as HTMLElement;
    assert.match(header.className, /\bpl-4\b/);
    const icon = dialog.querySelector("[data-testid='subagent-title-icon']") as Element;
    assert.match(icon?.getAttribute("class") ?? "", /\blucide-bot\b/);
    assert.equal(icon.nextElementSibling?.getAttribute("data-testid"), "subagent-title");
    // The brief came from the parent (no ledger entry says otherwise): its block is headed Parent, not You.
    assert.equal(dialog.querySelector("[data-testid='user-message']")?.firstElementChild?.textContent, "Parent");
    // The transcript takes the column's full height: no fixed share of the viewport, every wrapper a growing flex column.
    const box = dialog.querySelector("[data-testid='subagent-transcript']") as HTMLElement;
    assert.doesNotMatch(box.className, /\bh-\[/);
    assert.match(box.className, /\bflex-1\b/);
    assert.match((box.parentElement as HTMLElement).className, /\bflex\b.*\bflex-col\b|\bflex-col\b.*\bflex\b/);
    assert.match((box.parentElement as HTMLElement).className, /\bflex-1\b/);
    assert.equal(dialog.querySelector("[data-testid='subagent-hint']")?.textContent, "The subagent is not running: your message resumes it.");
    await act(async () => {
      (dialog.querySelector("[aria-label='Close']") as HTMLElement).click();
      await tick();
    });
    assert.equal(document.querySelector("[role='dialog']"), null);
  });
});
