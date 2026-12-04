import { button, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { NeedsYouBell } = await import("../../src/shared/shell/needs-you-bell.tsx");
const { SystemsProvider } = await import("../../src/shared/shell/systems-context.tsx");
const { workLinks } = await import("../../src/systems/work/links.ts");

afterEach(() => {
	unmountView();
	delete (globalThis as Record<string, unknown>).Notification;
	delete (document as unknown as Record<string, unknown>).visibilityState;
});

const card = { key: "card:luna:t1:c1", kind: "card", raisedAt: "2026-12-01T10:00:00Z", headline: "Pick a name", wolf: "luna", threadId: "t1", threadTitle: "Naming", callId: "c1", card: { tool: "ask", fields: [{ id: "q", kind: "text", label: "Secret question text" }] } };
const approval = { key: "approval:r1", kind: "approval", raisedAt: "2026-12-01T11:00:00Z", headline: "graduate approval: work-wolfpack-AAAAAAA", requestId: "r1", workId: "work-wolfpack-AAAAAAA", approvalKind: "graduate" };
const archiveApproval = { key: "approval:r2", kind: "approval", raisedAt: "2026-12-01T11:30:00Z", headline: "archive approval: Retire the old relay", requestId: "r2", workId: "work-wolfpack-BBBBBBB", approvalKind: "archive", title: "Retire the old relay" };
const answer = (items: unknown[], stale: string[] = []) => ({ items, counts: { total: items.length, card: 1, approval: items.length - 1, conflict: 0 }, stale, next: null });
const threadSystem = { id: "thread", required: true, links: { item: (id: string) => `#/threads?id=${id}` } };
const workSystem = { id: "work", required: false, links: workLinks };

function fakeApi(first: unknown) {
	const state = { answer: first, approved: [] as unknown[] };
	const api = {
		needsYou: { list: async () => state.answer },
		work: { approveRequest: async (a: unknown) => { state.approved.push(a); return {}; }, rejectRequest: async () => ({}) },
	};
	return { api, state };
}
const bell = (systems: unknown[], hidden: string[] = []) => (
	<SystemsProvider systems={systems as never} hidden={hidden as never}><NeedsYouBell variant="bar" /></SystemsProvider>
);
const bellButton = (host: Element) => host.querySelector("button[aria-label^=\"Needs you\"]") as HTMLButtonElement;
const dialog = () => document.body.querySelector("[role=\"dialog\"]");
const open = async (host: Element) => { await act(async () => { bellButton(host).click(); await tick(); }); };
const pressEscape = async () => { await act(async () => { const e = new (window as unknown as { Event: typeof Event }).Event("keydown") as Event & { key: string }; e.key = "Escape"; window.dispatchEvent(e); await tick(); }); };

/** A browser Notification the test drives: `made` holds every notification shown, `asked` counts permission requests. */
function fakeNotification(permission: string) {
	const made: Array<{ title: string; body: string | undefined }> = [];
	const state = { asked: 0 };
	class N {
		static permission = permission;
		static requestPermission = async () => { state.asked++; return "granted"; };
		onclick: unknown = null;
		constructor(title: string, o?: { body?: string }) { made.push({ title, body: o?.body }); }
	}
	(globalThis as Record<string, unknown>).Notification = N;
	return { made, state };
}
const hidden = () => Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });

describe("needs-you bell", () => {
	it("shows the count on the bell, lists items with their links, notes a wolf it could not reach, and refetches on the needs-you topic", async () => {
		const f = fakeApi(answer([card, approval], ["rex"]));
		const m = await mountView(bell([threadSystem, workSystem]), { hash: "#/", api: f.api });
		const b = bellButton(m.host);
		assert.equal(b.getAttribute("aria-label"), "Needs you, 2 waiting");
		assert.match(text(b), /2/);
		await open(m.host);
		const links = [...document.body.querySelectorAll("li a")].map((a) => a.getAttribute("href"));
		assert.deepEqual(links, ["#/threads?id=t1", "#/work?tab=approvals"]);
		assert.match(text(document.body), /Not reachable just now: rex/);
		f.state.answer = answer([card]);
		assert.ok(m.hub.subscribed("needs-you"));
		await act(async () => { m.hub.emit("needs-you", "needs-you.changed"); await tick(400); });
		assert.equal(bellButton(m.host).getAttribute("aria-label"), "Needs you, 1 waiting");
	});

	it("says nothing is waiting when the list is empty and hides the badge", async () => {
		const m = await mountView(bell([threadSystem, workSystem]), { hash: "#/", api: fakeApi(answer([])).api });
		assert.equal(bellButton(m.host).getAttribute("aria-label"), "Needs you");
		await open(m.host);
		assert.match(text(document.body), /Nothing is waiting for you\./);
	});

	it("works with Work hidden and Threads missing: items still show, the card links to the plain thread address and the approval has no link", async () => {
		const m = await mountView(bell([workSystem], ["work"]), { hash: "#/", api: fakeApi(answer([card, approval])).api });
		await open(m.host);
		assert.match(text(document.body), /Pick a name/);
		assert.match(text(document.body), /Graduate approval/);
		assert.deepEqual([...document.body.querySelectorAll("li a")].map((a) => a.getAttribute("href")), ["#/threads?id=t1"]);
	});

	it("names the work item on an approval row, \"Archive: <title>\" with the chip's id, and falls back to the id with no title", async () => {
		const m = await mountView(bell([threadSystem, workSystem]), { hash: "#/", api: fakeApi(answer([archiveApproval, approval])).api });
		await open(m.host);
		const rows = [...document.body.querySelectorAll("li")].map((li) => text(li));
		assert.match(rows[0]!, /Archive: Retire the old relay/);
		assert.match(rows[0]!, /BBBBBBB/);
		assert.match(rows[1]!, /Graduate approval/);
		assert.match(rows[1]!, /AAAAAAA/);
	});

	it("approves a request from the list and reloads", async () => {
		const f = fakeApi(answer([card, approval]));
		const m = await mountView(bell([threadSystem, workSystem]), { hash: "#/", api: f.api });
		await open(m.host);
		f.state.answer = answer([card]);
		await act(async () => { button(document.body, /^Approve$/)?.click(); await tick(); });
		assert.deepEqual(f.state.approved, [{ path: { rid: "r1" } }]);
		assert.equal(bellButton(m.host).getAttribute("aria-label"), "Needs you, 1 waiting");
	});

	it("shows the hub's refusal as an error state with a retry", async () => {
		const api = { needsYou: { list: async () => { throw Object.assign(new Error("The hub refused it."), { code: "forbidden" }); } } };
		const m = await mountView(bell([threadSystem]), { hash: "#/", api });
		await open(m.host);
		assert.match(text(document.body), /refused/);
		assert.ok(button(document.body, /Retry/));
	});

	it("opens a modal dialog outside the shell (in the body), closes on Escape, the backdrop or the close button, and gives focus back to the bell", async () => {
		const m = await mountView(bell([threadSystem]), { hash: "#/", api: fakeApi(answer([card])).api });
		const b = bellButton(m.host);
		let focused = 0; // linkedom does not track focus: count the calls to the bell's focus()
		b.focus = () => { focused++; };
		assert.equal(b.getAttribute("aria-haspopup"), "dialog");
		assert.equal(b.getAttribute("aria-expanded"), "false");
		await open(m.host);
		assert.equal(b.getAttribute("aria-expanded"), "true");
		assert.equal(dialog()?.getAttribute("aria-modal"), "true");
		assert.equal(m.host.contains(dialog()), false);
		await pressEscape();
		assert.equal(dialog(), null);
		assert.equal(focused, 1);
		await open(m.host);
		await act(async () => { (document.body.querySelector("[data-needs-you-backdrop]") as HTMLElement).click(); await tick(); });
		assert.equal(dialog(), null);
		await open(m.host);
		await act(async () => { (document.body.querySelector("button[aria-label=\"Close\"]") as HTMLElement).click(); await tick(); });
		assert.equal(dialog(), null);
		assert.equal(focused, 3); // once per close: Escape, backdrop, button
	});

	it("notifies a new card only while the page is hidden, with the wolf's name and none of the card text", async () => {
		const n = fakeNotification("granted");
		const f = fakeApi(answer([]));
		const m = await mountView(bell([threadSystem]), { hash: "#/", api: f.api });
		f.state.answer = answer([card]);
		await act(async () => { m.hub.emit("needs-you", "needs-you.changed"); await tick(400); });
		assert.deepEqual(n.made, []); // visible: no notification
		hidden();
		f.state.answer = answer([card, { ...card, key: "card:luna:t2:c2", threadId: "t2", callId: "c2", headline: "Another secret" }]);
		await act(async () => { m.hub.emit("needs-you", "needs-you.changed"); await tick(400); });
		assert.deepEqual(n.made, [{ title: "Needs you", body: "luna" }]);
	});

	it("asks for notification permission only when the owner clicks Notify me", async () => {
		const n = fakeNotification("default");
		const m = await mountView(bell([threadSystem]), { hash: "#/", api: fakeApi(answer([card])).api });
		await open(m.host);
		assert.equal(n.state.asked, 0);
		await act(async () => { button(document.body, /Notify me/)?.click(); await tick(); });
		assert.equal(n.state.asked, 1);
	});
});
