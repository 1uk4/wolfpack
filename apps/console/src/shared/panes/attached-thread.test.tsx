/** Seam: src/shared/chat-bar/attached-thread (AttachedThreadState) under a PaneProvider: what the bar attaches to, closed threads settling, and the optimistic "sent". */
import { dom, setWide } from "../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
const loc = { hash: "" };
const hist = {
  state: null as unknown,
  pushState(s: unknown, _t: string, url: string) {
    hist.state = s;
    loc.hash = url;
  },
  replaceState(s: unknown, _t: string, url: string) {
    hist.state = s;
    loc.hash = url;
  },
};
Object.assign(dom.window, { localStorage, location: loc, history: hist });

const { PaneProvider, useLayout } = await import("./pane-context.tsx");
const { SystemsProvider } = await import("../shell/systems-context.tsx");
const { AttachedThreadState, useAttachedThread } = await import("../chat-bar/attached-thread.tsx");
type Systems = Parameters<typeof PaneProvider>[0]["systems"];
type Api = NonNullable<ReturnType<typeof useAttachedThread>>;
type Threads = Parameters<typeof AttachedThreadState>[0]["threads"];
type Lookup = NonNullable<Parameters<typeof AttachedThreadState>[0]["useLookup"]>;

const View = () => null;
const systems = [
  { id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: View }] },
  { id: "work", nav: [], routes: [{ id: "work", path: "/work", title: "Work", view: View }] },
] as unknown as Systems;

const wolves = [{ name: "howler", status: "online" }];
const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, kind: "feature", status: "idle", ...extra });

let api!: Api;
let ctl!: ReturnType<typeof useLayout>["ctl"];
function Probe() {
  api = useAttachedThread()!;
  ctl = useLayout().ctl;
  return null;
}

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  mem.clear();
  hist.state = null;
  setWide(true);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
});

async function mount(hash: string, threads: Threads, extra: { reload?: () => void; useLookup?: Lookup } = {}): Promise<(next: Threads) => Promise<void>> {
  loc.hash = hash;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const tree = (t: Threads) => (
    <SystemsProvider systems={systems} hidden={[]}>
      <PaneProvider systems={systems}>
        <AttachedThreadState wolves={wolves} threads={t} loaded reload={extra.reload ?? (() => {})} storage={localStorage} useLookup={extra.useLookup}>
          <Probe />
        </AttachedThreadState>
      </PaneProvider>
    </SystemsProvider>
  );
  await act(async () => root!.render(tree(threads)));
  return async (next) => void (await act(async () => root!.render(tree(next))));
}

describe("AttachedThreadState", () => {
  it("attaches to the thread the focused pane shows and follows a focus change", async () => {
    const threads = { howler: [row("howler/a"), row("howler/b")] } as Threads;
    await mount("#/~p=%2Fthreads%3Fid%3Dhowler%252Fa~%2Fthreads%3Fid%3Dhowler%252Fb&r=0.5&o=0", threads);
    assert.equal(api.attached?.threadId, "howler/a");
    assert.equal(api.attached?.slug, "a");
    await act(async () => ctl.focus(1));
    assert.equal(api.attached?.threadId, "howler/b");
  });

  it("keeps a deliberate attach over the pane's thread until the panes show another thread", async () => {
    const threads = { howler: [row("howler/a"), row("howler/b"), row("howler/c")] } as Threads;
    await mount("#/threads?id=howler%2Fa", threads);
    await act(async () => api.attach({ wolf: "howler", threadId: "howler/b" }));
    assert.equal(api.attached?.threadId, "howler/b");
    await act(async () => ctl.navigate(0, "/threads?id=howler%2Fa"));
    assert.equal(api.attached?.threadId, "howler/b");
    await act(async () => ctl.navigate(0, "/threads?id=howler%2Fc"));
    assert.equal(api.attached?.threadId, "howler/c");
  });

  it("keeps the bar attached read-only to a closed thread, with its reason, and detaches only once the thread is gone", async () => {
    const open = { howler: [row("howler/a")] } as Threads;
    let gone = false;
    const useLookup: Lookup = (id) => ({ thread: undefined, gone: id === "howler/a" && gone, pending: false });
    const rerender = await mount("#/threads?id=howler%2Fa", open, { useLookup });
    assert.equal(api.attached?.threadId, "howler/a");
    await rerender({ howler: [row("howler/a", { closed: true, status: "busy" })] } as Threads);
    assert.equal(api.attached?.threadId, "howler/a");
    assert.equal(api.closedReason, "Feature graduated");
    await rerender({ howler: [row("howler/a", { closed: true, status: "idle" })] } as Threads);
    assert.equal(api.attached?.threadId, "howler/a");
    assert.equal(api.closedReason, "This thread is closed");
    await rerender({ howler: [row("howler/b")] } as Threads);
    assert.equal(api.attached?.threadId, "howler/a");
    gone = true;
    await rerender({ howler: [row("howler/b")] } as Threads);
    assert.equal(api.attached, null);
    assert.equal(api.closedReason, undefined);
  });

  it("shows working between a send and the wolf's report, and drops it when the send fails", async () => {
    await mount("#/threads?id=howler%2Fa", { howler: [row("howler/a")] } as Threads);
    assert.equal(api.working, false);
    await act(async () => api.markSent());
    assert.equal(api.working, true);
    await act(async () => api.clearSent());
    assert.equal(api.working, false);
  });

  it("lapses the optimistic working after 4 seconds when no status report arrives", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await mount("#/threads?id=howler%2Fa", { howler: [row("howler/a")] } as Threads);
      await act(async () => api.markSent());
      assert.equal(api.working, true);
      await act(async () => mock.timers.tick(4001));
      assert.equal(api.working, false);
    } finally {
      mock.timers.reset();
    }
  });
});
