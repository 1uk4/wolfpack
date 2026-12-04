import { button, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { NeedsYouBell } = await import("../../src/shared/shell/needs-you-bell.tsx");
const { SystemsProvider } = await import("../../src/shared/shell/systems-context.tsx");
const { workLinks } = await import("../../src/systems/work/links.ts");

afterEach(unmountView);

const card = { key: "card:luna:t1:c1", kind: "card", raisedAt: "2026-12-01T10:00:00Z", headline: "Pick a name", wolf: "luna", threadId: "t1", threadTitle: "Naming", callId: "c1" };
const approval = { key: "approval:r1", kind: "approval", raisedAt: "2026-12-01T11:00:00Z", headline: "graduate approval: work-wolfpack-AAA", requestId: "r1", workId: "work-wolfpack-AAA" };
const answer = (items: unknown[], stale: string[] = []) => ({ items, counts: { total: items.length, card: 1, approval: items.length - 1, conflict: 0 }, stale });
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
	<SystemsProvider systems={systems as never} hidden={hidden as never}><NeedsYouBell /></SystemsProvider>
);
const bellButton = (host: Element) => host.querySelector("button[aria-label^=\"Needs you\"]") as HTMLButtonElement;
const open = async (host: Element) => { await act(async () => { bellButton(host).click(); await tick(); }); };

describe("needs-you bell", () => {
	it("shows the count on the bell, lists items with their links, notes a wolf it could not reach, and refetches on the needs-you topic", async () => {
		const f = fakeApi(answer([card, approval], ["rex"]));
		const m = await mountView(bell([threadSystem, workSystem]), { hash: "#/", api: f.api });
		const b = bellButton(m.host);
		assert.equal(b.getAttribute("aria-label"), "Needs you, 2 waiting");
		assert.match(text(b), /^2$/);
		await open(m.host);
		const links = [...m.host.querySelectorAll("li a")].map((a) => a.getAttribute("href"));
		assert.deepEqual(links, ["#/threads?id=t1", "#/work?tab=approvals"]);
		assert.match(text(m.host), /Not reachable just now: rex/);
		f.state.answer = answer([card]);
		assert.ok(m.hub.subscribed("needs-you"));
		await act(async () => { m.hub.emit("needs-you", "needs-you.changed"); await tick(400); });
		assert.equal(bellButton(m.host).getAttribute("aria-label"), "Needs you, 1 waiting");
	});

	it("says nothing is waiting when the list is empty and hides the badge", async () => {
		const m = await mountView(bell([threadSystem, workSystem]), { hash: "#/", api: fakeApi(answer([])).api });
		assert.equal(bellButton(m.host).getAttribute("aria-label"), "Needs you");
		await open(m.host);
		assert.match(text(m.host), /Nothing is waiting for you\./);
	});

	it("works with Work hidden and Threads missing: items still show, the card links to the plain thread address and the approval has no link", async () => {
		const m = await mountView(bell([workSystem], ["work"]), { hash: "#/", api: fakeApi(answer([card, approval])).api });
		await open(m.host);
		assert.match(text(m.host), /Pick a name/);
		assert.match(text(m.host), /graduate approval/);
		assert.deepEqual([...m.host.querySelectorAll("li a")].map((a) => a.getAttribute("href")), ["#/threads?id=t1"]);
	});

	it("approves a request from the list and reloads", async () => {
		const f = fakeApi(answer([card, approval]));
		const m = await mountView(bell([threadSystem, workSystem]), { hash: "#/", api: f.api });
		await open(m.host);
		f.state.answer = answer([card]);
		await act(async () => { button(m.host, /^Approve$/)?.click(); await tick(); });
		assert.deepEqual(f.state.approved, [{ path: { rid: "r1" } }]);
		assert.equal(bellButton(m.host).getAttribute("aria-label"), "Needs you, 1 waiting");
	});

	it("shows the hub's refusal as an error state with a retry", async () => {
		const api = { needsYou: { list: async () => { throw Object.assign(new Error("The hub refused it."), { code: "forbidden" }); } } };
		const m = await mountView(bell([threadSystem]), { hash: "#/", api });
		await open(m.host);
		assert.match(text(m.host), /refused/);
		assert.ok(button(m.host, /Retry/));
	});
});
