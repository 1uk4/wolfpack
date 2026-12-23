/** Seam: PaneHost's standard header in the macOS desktop app. With the sidebar collapsed the first header clears the window buttons and hosts the open-sidebar toggle; a browser is unchanged. */
import { dom, setWide } from "../../testing/dom.ts";
import { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const mem = new Map<string, string>();
const loc = { hash: "#/plain" };
const hist = { state: null as unknown, pushState() {}, replaceState() {} };
Object.assign(dom.window, {
  localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) },
  location: loc,
  history: hist,
});

const { PaneHost } = await import("./pane-host.tsx");
const { PaneProvider } = await import("./pane-context.tsx");
const { publishSidebar } = await import("../shell/sidebar-state.ts");
type Systems = Parameters<typeof PaneHost>[0]["systems"];

const systems = [{ id: "work", nav: [], routes: [{ id: "plain", path: "/plain", title: "Plain", view: () => <p>body</p> }] }] as unknown as Systems;
const realUA = Object.getOwnPropertyDescriptor(globalThis, "navigator");

let root: Root | null = null;
let host: HTMLElement;
let opened = 0;
beforeEach(() => {
  setWide(true);
  opened = 0;
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  publishSidebar({ shown: true, open: () => {} });
  delete (dom.window as unknown as Record<string, unknown>).wolfpack;
  if (realUA) Object.defineProperty(globalThis, "navigator", realUA);
});

async function mount(desktop: boolean, shown: boolean): Promise<Element> {
  if (desktop) {
    Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Mozilla Electron/30" }, configurable: true });
    (dom.window as unknown as Record<string, unknown>).wolfpack = { platform: "darwin" };
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <PaneProvider systems={systems}>
        <PaneHost systems={systems} />
      </PaneProvider>,
    );
  });
  await act(async () => publishSidebar({ shown, open: () => void (opened += 1) }));
  return host.querySelector("header")!.firstElementChild!;
}

describe("pane header and the macOS window buttons", () => {
  it("collapsed sidebar in the mac app: the header row gets the inset and hosts the open toggle", async () => {
    const row = await mount(true, false);
    assert.equal(row.getAttribute("data-lights-inset"), "true");
    assert.equal(document.documentElement.hasAttribute("data-wp-inset-toggle"), true, "the floating toggle steps aside");
    const toggle = row.querySelector('button[aria-label="Open sidebar"]')!;
    assert.ok(toggle);
    await act(async () => void toggle.dispatchEvent(new Event("click", { bubbles: true })));
    assert.equal(opened, 1);
  });

  it("open sidebar in the mac app: no inset, no toggle", async () => {
    const row = await mount(true, true);
    assert.equal(row.getAttribute("data-lights-inset"), null);
    assert.equal(row.querySelector('button[aria-label="Open sidebar"]'), null);
    assert.equal(document.documentElement.hasAttribute("data-wp-inset-toggle"), false, "the floating toggle stays");
  });

  it("browser with a collapsed sidebar: header unchanged", async () => {
    const row = await mount(false, false);
    assert.equal(row.getAttribute("data-lights-inset"), null);
    assert.equal(row.querySelector('button[aria-label="Open sidebar"]'), null);
  });
});
