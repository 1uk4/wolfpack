/** Seam: the shell sidebar (rendered inside PaneProvider on a fake SDK) and the frame-data hooks it reads through. */
import { mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act } from "react";

const mem = new Map<string, string>();
const localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
const hist = {
	state: null as unknown,
	pushState(s: unknown, _t: string, url: string) { hist.state = s; (window.location as { hash: string }).hash = url; },
	replaceState(s: unknown, _t: string, url: string) { hist.state = s; (window.location as { hash: string }).hash = url; },
};
Object.assign(window, { localStorage, history: hist });

const { Sidebar } = await import("../../src/shared/shell/sidebar.tsx");
const { PaneProvider, useLayout } = await import("../../src/shared/panes/pane-context.tsx");
const { useFrameThreads, useFramePresence, useFrameNeedsYou } = await import("../../src/shared/shell/frame-data.ts");

const icon = () => null;
const systems = [
	{ id: "thread", required: true, links: {}, nav: [{ label: "Threads", icon, route: "threads" }], routes: [{ id: "threads", path: "/threads", title: "Threads" }] },
	{ id: "work", required: false, links: {}, nav: [{ label: "Work", icon, route: "work" }], routes: [{ id: "work", path: "/work", title: "Work" }] },
] as never;

const api = {
	threads: { list: async () => ({ items: [
		{ id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" },
		{ id: "t2", wolf: "luna", kind: "feature", title: "Fix the relay", status: "needs-you" },
	] }) },
	wolves: { list: async () => ({ items: [{ name: "luna", state: "online" }] }) },
	needsYou: { list: async () => ({ items: [], counts: { total: 0 }, stale: [], next: null }) },
};

function Focus() {
	return <span data-testid="focus">{useLayout().layout.panes[useLayout().layout.focus]?.route}</span>;
}
const view = <PaneProvider systems={systems}><Sidebar systems={systems} /><Focus /></PaneProvider>;
const focusRoute = (host: Element) => host.querySelector("[data-testid=focus]")!.textContent;

beforeEach(() => { mem.clear(); hist.state = null; });
afterEach(() => unmountView());

describe("sidebar", () => {
	it("a click on a section or a thread navigates the focused pane, and the focused page is marked", async () => {
		const m = await mountView(view, { hash: "#/work", api });
		const work = [...m.host.querySelectorAll("nav a")].find((a) => a.textContent === "Work")!;
		assert.equal(work.getAttribute("aria-current"), "page");
		const row = [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => /Fix the relay/.test(text(a)))! as HTMLElement;
		await act(async () => { row.click(); await tick(); });
		assert.equal(focusRoute(m.host), "/threads?id=t2");
		const again = [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => /Fix the relay/.test(text(a)))!;
		assert.equal(again.getAttribute("aria-current"), "page");
		assert.match(text(m.host.querySelector("[data-testid=wolf-badge]")!), /online/);
		assert.ok(m.host.querySelector("[data-testid=needs-you-dot]") === null, "the open thread needs no mark");
	});

	it("remembers a collapse across mounts", async () => {
		const m = await mountView(view, { hash: "#/work", api });
		await act(async () => { (m.host.querySelector("button[aria-label=\"Close sidebar\"]") as HTMLElement).click(); await tick(); });
		assert.equal(m.host.querySelector("[data-testid=sidebar]")!.getAttribute("data-open"), "false");
		unmountView();
		const m2 = await mountView(view, { hash: "#/work", api });
		assert.equal(m2.host.querySelector("[data-testid=sidebar]")!.getAttribute("data-open"), "false");
	});
});

describe("frame-data", () => {
	it("exposes threads, presence and needs-you as loads with ready data", async () => {
		let seen: Record<string, unknown> = {};
		function Probe() {
			seen = { t: useFrameThreads().load, p: useFramePresence().load, n: useFrameNeedsYou().load };
			return null;
		}
		await mountView(<Probe />, { hash: "#/", api });
		const s = seen as { t: { status: string; data: { id: string }[] }; p: { data: unknown }; n: { data: { counts: { total: number } } } };
		assert.equal(s.t.status, "ready");
		assert.deepEqual(s.t.data.map((x) => x.id), ["t1", "t2"]);
		assert.deepEqual(s.p.data, [{ name: "luna", online: true }]);
		assert.equal(s.n.data.counts.total, 0);
	});
});
