/** Seam: the thread page's right column (thread PanelHost mount): the shared panel scoped to the thread, in place of the status sidebar. */
import { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mountView, text, unmountView } from "../../helpers/mount-view.tsx";

let wide = true;
(globalThis as Record<string, unknown>).localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
(globalThis.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: wide, addEventListener() {}, removeEventListener() {} });

const { PanelHost, PanelToggle } = await import("../../../src/systems/thread/views/PanelHost.tsx");
const { SystemsContext } = await import("../../../src/shared/slots.tsx");
const { setPanelOpen } = await import("../../../src/systems/thread/model/panel-host.ts");
afterEach(unmountView);

const Activity = ({ scope }: { scope?: { wolf?: string; feature?: string } }) => <p data-testid="activity">activity {scope?.wolf}/{scope?.feature}</p>;
const Memory = () => <p>memory</p>;
const Aside = () => <p data-testid="this-thread">context and compact</p>;
const systems = [
	{ id: "activity", required: true, slots: {}, nav: [{ group: "knowledge" }], panel: { id: "activity", label: "Activity", view: Activity, order: 1 } },
	{ id: "memory", required: true, slots: {}, nav: [{ group: "knowledge" }], panel: { id: "memory", label: "Memory", view: Memory, order: 2 } },
	{ id: "mem-aside", required: true, nav: [], slots: { "thread.aside": Aside } },
] as never;
const prefs = { read: async () => ({ value: [] }) };
const ctx = { id: "howler/f1", loaded: true, snapshot: { thread: { wolf: "howler", kind: "feature" } } } as never;
const mount = () => mountView(<SystemsContext.Provider value={systems}><PanelToggle ctx={ctx} /><PanelHost ctx={ctx} /></SystemsContext.Provider>, { hash: "#/", api: {}, prefs });

describe("thread panel", () => {
	it("desktop: open on Activity, scoped to the wolf and the feature thread", async () => {
		wide = true; setPanelOpen(true);
		const m = await mount();
		assert.match(text(m.host.querySelector("[data-testid=activity]")!), /activity howler\/f1/);
	});
	it("phone: closed until the toolbar button opens it", async () => {
		wide = false; setPanelOpen(true);
		const m = await mount();
		assert.equal(m.host.querySelector("[data-testid=activity]"), null);
		await act(async () => { (m.host.querySelector("button[aria-label='Open panel']") as HTMLElement).click(); });
		assert.ok(m.host.ownerDocument.querySelector("[data-testid=activity]"));
	});
	it("keeps the thread-only details reachable inside the panel", async () => {
		wide = true; setPanelOpen(true);
		const m = await mount();
		const d = m.host.querySelector("details") as HTMLElement;
		assert.match(text(d), /This thread/);
		assert.match(text(d), /context and compact/);
	});
});
