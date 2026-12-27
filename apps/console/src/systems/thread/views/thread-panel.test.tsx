/** Seam: the thread page's right column (thread PanelHost mount): the shared panel scoped to the thread, in place of the status sidebar. */
import { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mountView, text, unmountView } from "../../../testing/mount-view.tsx";

let wide = true;
(globalThis as Record<string, unknown>).localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
(globalThis.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: wide, addEventListener() {}, removeEventListener() {} });

const { PanelHost, PanelToggle } = await import("./panel-host.tsx");
const { SystemsContext } = await import("../../../shared/slots.tsx");
const { setPanelOpen } = await import("../model/panel-host.ts");
afterEach(unmountView);

const Activity = ({ scope }: { scope?: { wolf?: string; feature?: string } }) => (
  <p data-testid="activity">
    activity {scope?.wolf}/{scope?.feature}
  </p>
);
const Memory = () => <p>memory</p>;
const systems = [
  { id: "activity", required: true, slots: {}, nav: [{ group: "knowledge" }], panel: { id: "activity", label: "Activity", view: Activity, order: 1 } },
  { id: "memory", required: true, slots: {}, nav: [{ group: "knowledge" }], panel: { id: "memory", label: "Memory", view: Memory, order: 2 } },
] as never;
const prefs = { read: async () => ({ value: [] }) };
const ctx = { id: "howler/f1", loaded: true, snapshot: { thread: { wolf: "howler", kind: "feature" } } } as never;
const mount = () =>
  mountView(
    <SystemsContext.Provider value={systems}>
      <PanelToggle ctx={ctx} />
      <PanelHost ctx={ctx} />
    </SystemsContext.Provider>,
    { hash: "#/", api: {}, prefs },
  );

describe("thread panel", () => {
  it("desktop: open on Activity, scoped to the wolf and the feature thread", async () => {
    wide = true;
    setPanelOpen(true);
    const m = await mount();
    assert.match(text(m.host.querySelector("[data-testid=activity]")!), /activity howler\/f1/);
  });
  it("phone: closed until the toolbar button opens it", async () => {
    wide = false;
    setPanelOpen(true);
    const m = await mount();
    assert.equal(m.host.querySelector("[data-testid=activity]"), null);
    await act(async () => {
      (m.host.querySelector("button[aria-label='Open panel']") as HTMLElement).click();
    });
    assert.ok(m.host.ownerDocument.querySelector("[data-testid=activity]"));
  });
  it('shows only the tabs and content: no "This thread" block', async () => {
    wide = true;
    setPanelOpen(true);
    const m = await mount();
    assert.ok(m.host.querySelector("[data-testid=activity]"));
    assert.equal(m.host.querySelector("details"), null);
    assert.doesNotMatch(text(m.host), /This thread/);
  });
});
