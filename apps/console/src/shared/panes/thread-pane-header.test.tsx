/** Seam: ThreadPage inside a pane fills the standard header: status (wolf, model, working/idle), the status panel in the body (overlay on desktop, flow on a phone). */
import { dom, setWide } from "../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const loc = { hash: "" };
const hist = { state: null as unknown, pushState() {}, replaceState() {} };
const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.assign(globalThis, { ResizeObserver: FakeResizeObserver, getComputedStyle: () => ({ getPropertyValue: () => "" }) });
Object.assign(dom.window, { ResizeObserver: FakeResizeObserver, scrollY: 0, localStorage, location: loc, history: hist });

const { PaneHost } = await import("./pane-host.tsx");
const { RuntimeProvider } = await import("../app/app.tsx");
const { createQueryClient } = await import("../query/query-client.ts");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { V1ClientError } = await import("@wolfpack/client/browser");
const { PaneProvider } = await import("./pane-context.tsx");
const { ThreadPage } = await import("../../systems/thread/views/index.ts");
type Api = Parameters<typeof ThreadPage>[0]["api"];
type Systems = Parameters<typeof PaneHost>[0]["systems"];

const tick = () => new Promise((r) => setTimeout(r, 20));
const thread = {
  id: "howler/f1",
  wolf: "howler",
  kind: "feature",
  title: "Fix the lamp",
  busy: false,
  lastEventId: 3,
  boundItem: "work-wolfpack-AbC1234",
  settings: { tier: "main", autonomy: "ask" },
  messages: [],
  pendingCards: [],
};
const api: Api = {
  snapshotFirst: false,
  listThreads: async () => [],
  getThread: (async () => thread) as unknown as Api["getThread"],
  getThreadFocus: async () => ({ workspace: null, itemId: null }),
  submit: async () => ({ messageId: "m", disposition: "started" }) as never,
  abort: async () => {},
  answerCard: async () => ({}),
  skipCard: async () => ({}),
  watchThread: async function* (_id: string, o?: { onState?: (s: "live") => void }) {
    o?.onState?.("live");
    await new Promise(() => {});
  } as Api["watchThread"],
};
const View = () => <ThreadPage api={api} id="howler/f1" />;
const systems = [{ id: "thread", nav: [], routes: [{ id: "chat", path: "/chat", title: "Chat", view: View }] }] as unknown as Systems;

// The status slot reads the git row and cost: a thread without a worktree and one the server has no cost for.
const runtime = {
  client: {
    api: {
      threads: {
        git: async () => ({ worktree: null }),
        cost: async () => {
          throw new V1ClientError("not_found", "none");
        },
      },
    },
  },
} as never;
const queries = createQueryClient({ queries: { retry: false, gcTime: 0 } });
let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  loc.hash = "#/chat";
  setWide(true);
});
afterEach(() => {
  queries.clear();
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
});
async function mount(): Promise<void> {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <RuntimeProvider runtime={runtime}>
        <QueryClientProvider client={queries}>
          <PaneProvider systems={systems}>
            <PaneHost systems={systems} />
          </PaneProvider>
        </QueryClientProvider>
      </RuntimeProvider>,
    );
    await tick();
    await tick();
  });
}
const slot = (name: string) => host.querySelector(`[data-slot="${name}"]`);

describe("thread in a pane header", () => {
  it("desktop: status shows idle (no wolf name, tier or git); the status panel overlays the body, not the header; the title is the thread's", async () => {
    await mount();
    assert.equal(host.querySelector("h1")?.textContent, "Fix the lamp");
    assert.match(slot("status")?.textContent ?? "", /^Idle/);
    assert.equal(slot("second-row"), null);
    assert.ok(host.querySelector('[data-testid="thread-page"] [data-testid="status-column"] [data-testid="status-panel"]'));
    assert.equal(host.querySelectorAll('[data-testid="status-panel"]').length, 1);
  });

  it("the status panel floats over the top of the transcript with no band behind it", async () => {
    for (const wide of [true, false]) {
      setWide(wide);
      await mount();
      const col = host.querySelector('[data-testid="status-column"]') as HTMLElement;
      assert.match(col.className, /absolute/);
      assert.match(col.className, /pointer-events-none/);
      assert.equal(col.parentElement?.querySelector('[data-testid="transcript-column"]') !== null && col.parentElement?.firstElementChild === col, true);
      assert.match((col.querySelector('[data-testid="status-panel"] > div') as HTMLElement).className, /pointer-events-auto/);
      assert.match(col.className, /min-w-0/);
      act(() => root!.unmount());
      root = null;
      host.remove();
    }
  });

  it("phone: the header has no second row, so the status panel stays in the page body", async () => {
    setWide(false);
    await mount();
    assert.equal(slot("second-row"), null);
    assert.ok(host.querySelector('[data-testid="thread-page"] [data-testid="status-panel"]'));
  });

  it("two panes: the side panel toggle is a checked menu item that toggles the panel; a lone pane keeps the icon button", async () => {
    const { isPanelOpen } = await import("../../systems/thread/model/panel-host.ts");
    const before = isPanelOpen();
    loc.hash = "#/~p=%2Fchat~%2Fchat&r=0.5&o=0";
    await mount();
    assert.equal(host.querySelector('button[aria-label="Side panel"]'), null);
    await act(
      async () =>
        void host
          .querySelector('button[aria-label="Pane menu"]')!
          .dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })),
    );
    const item = document.body.querySelector('[role="menuitemcheckbox"]')!;
    assert.match(item.textContent ?? "", /Side panel/);
    assert.equal(item.getAttribute("aria-checked"), String(before));
    await act(async () => void item.dispatchEvent(Object.assign(new dom.window.Event("click", { bubbles: true, cancelable: true }), { button: 0 })));
    assert.equal(isPanelOpen(), !before);
    await act(async () => void root!.unmount());
    root = null;
    host.remove();
    loc.hash = "#/chat";
    await mount();
    assert.equal(host.querySelector('button[aria-label="Side panel"]')?.getAttribute("aria-pressed"), String(!before));
  });
  it("two panes: the menu has a Colour submenu whose choice writes the thread colour like the picker does", async () => {
    const updates: unknown[] = [];
    const prev = api.update;
    api.update = (async (_id: string, patch: unknown) => {
      updates.push(patch);
      return {};
    }) as Api["update"];
    try {
      loc.hash = "#/chat~%2Fchat&r=0.5&o=0".replace("#/chat~", "#/~p=%2Fchat~");
      await mount();
      const key = (el: Element, k: string) =>
        act(async () => void el.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: k })));
      await key(host.querySelector('button[aria-label="Pane menu"]')!, "Enter");
      const sub = [...document.body.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent?.trim() === "Colour")!;
      await key(sub, "ArrowRight");
      const red = [...document.body.querySelectorAll('[role="menuitemradio"]')].find((e) => e.textContent?.trim() === "Red")!;
      await act(async () => void red.dispatchEvent(Object.assign(new dom.window.Event("click", { bubbles: true, cancelable: true }), { button: 0 })));
      assert.deepEqual(updates, [{ color: "red" }]);
    } finally {
      api.update = prev;
    }
  });
});
