/** Seam: ThreadPage in a pane: the side panel in a pane too narrow to dock it (work-wolfpack-1yTwvK8). */
import { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { location, mountView, unmountView } from "../../../testing/mount-view.tsx";

let paneWidth = 800;
const resizers = new Set<() => void>();
class Resizer {
  private fire: () => void;
  constructor(cb: (e: unknown[]) => void) {
    this.fire = () => cb([{ contentRect: { width: paneWidth, height: 800 } }]);
  }
  observe(): void {
    resizers.add(this.fire);
    queueMicrotask(this.fire);
  }
  unobserve(): void {}
  disconnect(): void {
    resizers.delete(this.fire);
  }
}
const stored = new Map<string, string>();
const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: () => {} };
let focusedPanel = 0;
const proto = (window as unknown as { HTMLElement: { prototype: Record<string, unknown> } }).HTMLElement.prototype;
proto.getBoundingClientRect = () => ({ width: paneWidth, height: 800, top: 0, left: 0 });
proto.focus = function (this: HTMLElement) {
  if (this.getAttribute("role") === "dialog") focusedPanel++;
};
Object.assign(globalThis, { ResizeObserver: Resizer, localStorage: storage, getComputedStyle: () => ({ getPropertyValue: () => "" }) });
Object.assign(window, {
  ResizeObserver: Resizer,
  localStorage: storage,
  scrollY: 0,
  history: { state: null, pushState() {}, replaceState() {} },
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
});

const { PaneHost } = await import("../../../shared/panes/pane-host.tsx");
const { PaneProvider } = await import("../../../shared/panes/pane-context.tsx");
const { SystemsContext } = await import("../../../shared/slots.tsx");
const { ThreadPage } = await import("./index.ts");
const { isPanelOpen, setPanelOpen } = await import("../model/panel-host.ts");

const thread = { id: "howler/f1", wolf: "howler", kind: "feature", title: "Lamp", settings: {}, messages: [], pendingCards: [], lastEventId: 1 };
const api = {
  snapshotFirst: false,
  listThreads: async () => [],
  getThread: async () => thread,
  getThreadFocus: async () => ({ workspace: null, itemId: null }),
  watchThread: async function* () {
    await new Promise(() => {});
  },
};
const View = () => <ThreadPage api={api as never} id="howler/f1" />;
const Activity = () => <p data-testid="activity">activity</p>;
const systems = [
  { id: "thread", required: true, slots: {}, nav: [], routes: [{ id: "chat", path: "/chat", title: "Chat", view: View }] },
  {
    id: "activity",
    required: true,
    slots: {},
    nav: [{ group: "knowledge" }],
    routes: [],
    panel: { id: "activity", label: "Activity", view: Activity, order: 1 },
  },
] as never;

const mount = () =>
  mountView(
    <SystemsContext.Provider value={systems}>
      <PaneProvider systems={systems}>
        <PaneHost systems={systems} />
      </PaneProvider>
    </SystemsContext.Provider>,
    { hash: "#/chat", api: {}, prefs: { read: async () => ({ value: [] }) }, settle: false },
  );
const drawn = () => document.querySelector("[data-testid=activity]") !== null;
const click = (label: string) => act(async () => void (document.querySelector(`button[aria-label='${label}']`) as HTMLElement).click());
const resize = (w: number) =>
  act(async () => {
    paneWidth = w;
    for (const f of [...resizers]) f();
  });

beforeEach(() => {
  location.hash = "#/chat";
  focusedPanel = 0;
  setPanelOpen(true);
});
afterEach(unmountView);

describe("side panel in a narrow pane", () => {
  it("is not drawn and takes no focus on load; the header button opens and closes it without touching the wide state", async () => {
    paneWidth = 800;
    await mount();
    assert.equal(drawn(), false);
    assert.equal(focusedPanel, 0);
    assert.equal(document.querySelector("button[aria-label='Side panel']")?.getAttribute("aria-pressed"), "false");
    await click("Side panel");
    assert.equal(drawn(), true);
    assert.ok(document.querySelector("[role=dialog]"));
    await click("Side panel");
    assert.equal(drawn(), false);
    assert.equal(isPanelOpen(), true);
  });

  it("a wide pane keeps it docked; narrowing hides it and widening restores it", async () => {
    paneWidth = 1200;
    await mount();
    assert.equal(drawn(), true);
    assert.ok(document.querySelector("[role=dialog]") === null);
    await resize(800);
    assert.equal(drawn(), false);
    await resize(1200);
    assert.equal(drawn(), true);
  });
});
