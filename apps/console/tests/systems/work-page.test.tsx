import { button, createConnectionStore, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { WorkPage } = await import("../../src/systems/work/views/index.tsx");
const work = (await import("../../src/systems/work/index.ts")).default;

afterEach(unmountView);

const ID = "work-alpha-Feat001";
const row = (o: { id: string; title: string; kind: string; stage: string } & Record<string, unknown>) => ({ dependsOn: [] as string[], domain: "alpha", ...o });
const ITEMS = () => [
	row({ id: "work-alpha-Init001", title: "Launch", kind: "initiative", stage: "plan" }),
	row({ id: ID, title: "Ship the console", kind: "feature", stage: "in_build", partOf: "work-alpha-Init001", assignee: "wolf1", created: "2026-12-01" }),
	row({ id: "work-alpha-Task001", title: "Write tests", kind: "task", stage: "in_build", partOf: ID, assignee: "wolf1" }),
	row({ id: "work-alpha-Loose01", title: "Stray idea", kind: "idea", stage: "idea" }),
];
const pending = (id: string, extra: Record<string, unknown> = {}) => ({ id, workId: ID, kind: "archive", requestedBy: { wolf: "wolf1" }, requestedAt: "2026-12-02T10:00:00.000Z", preview: null, target: null, status: "pending", ...extra });

/** A fake `/v1` client. Tests change `state` to simulate the hub changing, and read `calls` for what the console sent. */
function fakeApi() {
	const calls = { update: [] as unknown[], opts: [] as unknown[], holds: [] as unknown[], getCount: 0, approve: [] as string[], reject: [] as unknown[], preview: [] as unknown[], confirm: [] as unknown[], listed: 0 };
	const state = { items: ITEMS(), requests: [pending("r1")], graduation: { state: "none" } as Record<string, unknown>, stage: "in_build", approveError: null as Error | null, updateError: null as Error | null };
	const api = {
		workspaces: { list: async () => ({ items: [{ id: "alpha", name: "alpha", label: "Alpha" }], next: null }) },
		wolves: { list: async () => ({ items: [{ id: "wolf1", name: "wolf1", status: "online" }, { id: "wolf2", name: "wolf2", status: "online" }], next: null }) },
		work: {
			list: async (a?: { query?: { partOf?: string; ids?: string } }) => {
				calls.listed++;
				const q = a?.query ?? {};
				const items = q.partOf ? state.items.filter((i) => (i as { partOf?: string }).partOf === q.partOf) : q.ids ? state.items.filter((i) => q.ids!.split(",").includes(i.id)) : state.items;
				return { items, next: null };
			},
			get: async () => { calls.getCount++; return { item: { ...state.items[1], stage: state.stage, successCriteria: "It ships." }, body: "## Plan\nDo the thing.", etag: `1.${calls.getCount}` }; },
			getRecord: async () => ({ id: ID, title: "Ship the console", kind: "feature", stage: state.stage, plan: "", record: "- decided on hashes", log: [] }),
			update: async (a: unknown, o?: unknown) => { calls.update.push(a); calls.opts.push(o); if (state.updateError) throw state.updateError; return { item: state.items[1] }; },
			hold: async () => ({ item: state.items[1] }),
			unhold: async (_a: unknown, o?: unknown) => { calls.holds.push(o); return { item: state.items[1] }; },
			listRequests: async () => ({ requests: state.requests }),
			approveRequest: async (a: { path: { rid: string } }) => { calls.approve.push(a.path.rid); if (state.approveError) throw state.approveError; return { request: pending(a.path.rid, { status: "approved" }) }; },
			rejectRequest: async (a: unknown) => { calls.reject.push(a); return { request: pending("r1", { status: "rejected" }) }; },
			graduationStatus: async () => state.graduation,
			previewGraduation: async (a: unknown) => { calls.preview.push(a); state.graduation = { state: "preview_ready", preview: { itemId: ID, kind: "feature", title: "Ship the console", domain: "alpha", contributions: [{ id: "c1", title: "Console on the SDK", summary: "What changed", body: "", initiative: false }], foldedObservations: 0, warnings: [], archive: [{ id: ID, title: "Ship the console" }], token: "tok-1", createdAt: "2026-12-03T10:00:00.000Z", readiness: { ready: true } } }; return { jobId: "j1" }; },
			confirmGraduation: async (a: unknown) => { calls.confirm.push(a); state.graduation = { state: "graduated", jobId: "j1", result: { graduated: true, entries: ["c1"], archived: [ID], lateFolded: 0, unbound: 0, closedThreads: [] } }; return state.graduation; },
		},
	};
	return { api, calls, state };
}

/** Sets a select's value the way a user picks it. */
async function pick(host: Element, label: string, value: string): Promise<void> {
	const el = host.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement;
	await act(async () => { for (const o of [...el.querySelectorAll("option")]) { if (o.getAttribute("value") === value) o.setAttribute("selected", ""); else o.removeAttribute("selected"); } el.dispatchEvent(new (globalThis.window as unknown as { Event: typeof Event }).Event("change", { bubbles: true })); await tick(); });
}
const click = async (host: Element, re: RegExp) => { await act(async () => { button(host, re)!.click(); await tick(); }); };

describe("Work list on a fake SDK client", () => {
	it("groups items as initiative > feature > task with the Inbox last, and links each row to its item", async () => {
		const m = await mountView(<WorkPage />, { hash: "#/work", api: fakeApi().api });
		const t = text(m.host);
		assert.ok(t.indexOf("Launch") < t.indexOf("Ship the console"));
		assert.ok(t.indexOf("Ship the console") < t.indexOf("Write tests"));
		assert.ok(t.indexOf("Write tests") < t.indexOf("Stray idea"));
		assert.match(t, /1\/1 shipped|0\/1 shipped/);
		const hrefs = [...m.host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		assert.ok(hrefs.includes(`#/work?id=${ID}`));
	});

	it("filters by stage and open-only, and the phone keeps them behind a Filters button", async () => {
		const m = await mountView(<WorkPage />, { hash: "#/work", api: fakeApi().api });
		const filters = button(m.host, /filters/i)!;
		assert.equal(filters.getAttribute("aria-expanded"), "false");
		assert.match(document.getElementById(filters.getAttribute("aria-controls")!)!.className, /\bhidden\b/);
		await pick(m.host, "Stage", "idea");
		assert.match(text(m.host), /Stray idea/);
		assert.doesNotMatch(text(m.host), /Write tests/);
		assert.match(button(m.host, /filters/i)!.textContent ?? "", /\(1\)/);
	});

	it("an empty workspace says so", async () => {
		const f = fakeApi();
		f.state.items = [];
		const m = await mountView(<WorkPage />, { hash: "#/work", api: f.api });
		assert.match(text(m.host), /No work in this workspace yet/);
	});
});

describe("Work detail on a fake SDK client", () => {
	it("shows the header chips, the working document, the Record, the children and the criteria", async () => {
		const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: fakeApi().api });
		const t = text(m.host);
		assert.match(t, /Ship the console/);
		assert.match(t, /in build/);
		assert.match(t, /wolf1/);
		assert.match(t, /Do the thing/);
		assert.match(t, /decided on hashes/);
		assert.match(t, /It ships\./);
		assert.match(t, /Write tests/);
		assert.ok([...m.host.querySelectorAll("a")].some((a) => a.getAttribute("href") === "#/work?id=work-alpha-Init001"));
	});

	it("a stage change sends one patch with the stage", async () => {
		const f = fakeApi();
		const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
		await pick(m.host, "Stage", "shipped");
		await click(m.host, /change stage/i);
		assert.deepEqual(f.calls.update, [{ path: { id: ID }, body: { stage: "shipped" } }]);
		assert.match(text(m.host), /Moved to shipped/);
	});

	it("a stage change sends the loaded etag as If-Match, and a stale one says so and reloads", async () => {
		const f = fakeApi();
		const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
		await pick(m.host, "Stage", "shipped");
		f.state.updateError = new V1ClientError("precondition_failed", "stale", undefined, undefined, 412);
		await click(m.host, /change stage/i);
		assert.deepEqual(f.calls.opts, [{ ifMatch: "1.1" }]);
		assert.match(text(m.host), /Changed elsewhere; reloaded\./);
		assert.equal(f.calls.getCount, 2);
		await click(m.host, /^release$/i);
		assert.deepEqual(f.calls.holds, [{ ifMatch: "1.2" }]);
	});

	it("a stage change made elsewhere shows after a work.* event, with no reload", async () => {
		const f = fakeApi();
		const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
		assert.match(text(m.host), /in build/);
		f.state.stage = "shipped";
		await act(async () => { m.hub.emit("work.items", "work.stage-changed"); await tick(350); });
		assert.match(text(m.host), /shipped/);
	});

	it("graduation: preview first, then confirm sends the preview's token", async () => {
		const f = fakeApi();
		f.state.stage = "shipped";
		const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
		assert.equal(button(m.host, /confirm graduation/i), undefined);
		await click(m.host, /preview graduation/i);
		assert.match(text(m.host), /Console on the SDK/);
		await click(m.host, /confirm graduation/i);
		assert.deepEqual(f.calls.confirm, [{ path: { id: ID }, body: { token: "tok-1" } }]);
		assert.match(text(m.host), /Graduated: 1 KB entry/);
	});

	it("disables every write while the hub is down", async () => {
		const connection = createConnectionStore();
		connection.report("fail");
		const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: fakeApi().api, connection });
		assert.equal(button(m.host, /^release$/i)!.disabled, true);
		assert.equal(button(m.host, /^reassign$/i)!.disabled, true);
		assert.equal(button(m.host, /preview graduation/i)!.disabled, true);
	});
});

describe("Work approvals on a fake SDK client", () => {
	it("approve sends the request id and the list refreshes", async () => {
		const f = fakeApi();
		const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
		assert.match(text(m.host), /Archive/);
		f.state.requests = [];
		await click(m.host, /^approve$/i);
		assert.deepEqual(f.calls.approve, ["r1"]);
		assert.match(text(m.host), /Nothing is waiting for approval/);
	});

	it("reject asks twice, then sends the reject", async () => {
		const f = fakeApi();
		const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
		await click(m.host, /^reject$/i);
		assert.equal(f.calls.reject.length, 0);
		await click(m.host, /confirm reject/i);
		assert.deepEqual(f.calls.reject, [{ path: { rid: "r1" }, body: {} }]);
	});

	it("a non-owner sees the hub's refusal in plain words", async () => {
		const f = fakeApi();
		f.state.approveError = new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
		const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
		await click(m.host, /^approve$/i);
		assert.match(text(m.host), /Only the owner can do that/);
	});

	it("a 409 reads as already settled and the list refreshes", async () => {
		const f = fakeApi();
		f.state.approveError = new V1ClientError("conflict", "already decided", undefined, undefined, 409);
		const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
		f.state.requests = [];
		await click(m.host, /^approve$/i);
		assert.match(text(m.host), /Nothing is waiting for approval/);
		assert.match(text(m.host), /Already settled/);
	});

	it("a request event adds a new request without a reload", async () => {
		const f = fakeApi();
		const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
		f.state.requests = [pending("r1"), pending("r2", { kind: "graduate" })];
		await act(async () => { m.hub.emit("work.items", "request.created"); await tick(350); });
		assert.match(text(m.host), /Graduate into the KB/);
	});
});

describe("Work links", () => {
	it("item(id) builds the hash address other systems link to", () => {
		assert.equal(work.links.item(ID), `#/work?id=${ID}`);
		assert.equal(work.links.list("alpha"), "#/work?workspace=alpha");
		assert.equal(work.links.approvals(), "#/work?tab=approvals");
	});
});
