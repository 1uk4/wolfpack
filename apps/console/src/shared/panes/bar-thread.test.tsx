/** Seam: src/shared/panes/bar-thread (useBarThread) under a PaneProvider: which thread the floating bar attaches to. */
import { dom, setWide } from "../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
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
const { useBarThread } = await import("./bar-thread.ts");
const { SystemsProvider } = await import("../shell/systems-context.tsx");
type Systems = Parameters<typeof PaneProvider>[0]["systems"];

const View = () => null;
const systems = [
  { id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: View }] },
  { id: "work", nav: [], routes: [{ id: "work", path: "/work", title: "Work", view: View }] },
] as unknown as Systems;

let ctl!: ReturnType<typeof useLayout>["ctl"];
let barThread: string | null = null;
function Probe() {
  ctl = useLayout().ctl;
  barThread = useBarThread();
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

async function mount(hash: string): Promise<void> {
  loc.hash = hash;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <SystemsProvider systems={systems} hidden={[]}>
        <PaneProvider systems={systems}>
          <Probe />
        </PaneProvider>
      </SystemsProvider>,
    );
  });
}

describe("useBarThread", () => {
  it("follows the thread shown in the most recently focused pane", async () => {
    await mount("#/~p=%2Fthreads%3Fid%3Dhowler%252Fa~%2Fthreads%3Fid%3Dhowler%252Fb&r=0.5&o=0");
    assert.equal(barThread, "howler/a");
    await act(async () => ctl.focus(1));
    assert.equal(barThread, "howler/b");
    await act(async () => ctl.focus(0));
    assert.equal(barThread, "howler/a");
  });

  it("keeps the last thread when no pane shows one, and after a reload", async () => {
    await mount("#/threads?id=howler%2Fa");
    assert.equal(barThread, "howler/a");
    await act(async () => ctl.navigate(0, "/work?id=7"));
    assert.equal(barThread, "howler/a");
    await act(async () => root!.unmount());
    root = null;
    host.remove();
    await mount("#/work?id=9");
    assert.equal(barThread, "howler/a");
  });
});
