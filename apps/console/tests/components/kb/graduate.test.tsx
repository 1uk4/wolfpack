/**
 * Graduating from the app, as background jobs: the pure readiness / wolf-choice rules, and the flow in the Work list and in
 * the graph pane: Graduate → confirmation step (wolf, observation count) → loader while the preview job runs → Review →
 * modal (entries, folded count, warnings) → Confirm → loader while the confirm job runs → refresh and a toast. The state
 * lives in a store shared by both places and survives closing the Work view. Node test runner, linkedom, injected fakes: nothing here can reach a real wolf.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const store = new Map<string, string>();
Object.assign(globalThis, {
	window: Object.assign(dom.window, { innerWidth: 1600 }),
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	KeyboardEvent: dom.window.KeyboardEvent,
	CustomEvent: dom.window.CustomEvent,
	Event: dom.window.Event,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	self: globalThis,
	IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	localStorage: {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k),
	},
});

const { WorkList } = await import("../../../components/work/work-view.tsx");
const { FakeNav } = await import("../../helpers/fake-nav.tsx");
const { GraphPane, clearPaneCache } = await import("../../../components/graph/graph-pane.tsx");
const { GraduateToasts } = await import("../../../components/kb/graduate-toasts.tsx");
const { graduateStore } = await import("../../../components/kb/graduate-store.ts");
const { onGraduated } = await import("../../../components/kb/graduation-signal.ts");
const { graduateState, graduationWolf } = await import("../../../src/core/kb/graduate.ts");
const { buildWorkTable } = await import("../../../src/core/work/work-table.ts");
const { describeNode } = await import("../../../src/core/graph/kb-graph-model.ts");
import type { GraduateClient } from "../../../components/kb/graduate-client.ts";
import type { KbResult } from "../../../components/kb/kb-client.ts";
import type { WorkClient } from "../../../components/work/work-client.ts";
import type { GraduationObservations, GraduationPreview, GraduationResult, GraduationStatus, KbGraph, WorkListItem } from "../../../src/core/kb/kb.ts";
import type { NodeCard } from "../../../src/core/graph/kb-graph-model.ts";

// ---- pure -----------------------------------------------------------------------

describe("graduateState", () => {
	const f = { kind: "feature", stage: "shipped" };
	it("is ready when it has tasks and all are complete", () => {
		assert.deepEqual(graduateState(f, [{ stage: "shipped" }, { stage: "live" }]), { show: true, ready: true, reason: "" });
	});
	it("counts the open tasks as the reason", () => {
		assert.deepEqual(graduateState({ kind: "feature", stage: "in_build" }, [{ stage: "shipped" }, { stage: "plan" }, { stage: "in_build" }]), { show: true, ready: false, reason: "2 tasks open" });
		assert.equal(graduateState(f, [{ stage: "plan" }]).reason, "1 task open");
	});
	it("a feature without tasks is not ready", () => {
		assert.deepEqual(graduateState(f, []), { show: true, ready: false, reason: "no tasks yet" });
	});
	it("without the tasks, shipped counts as ready and anything else is not shipped yet", () => {
		assert.equal(graduateState(f, null).ready, true);
		assert.deepEqual(graduateState({ kind: "feature", stage: "plan" }, null), { show: true, ready: false, reason: "not shipped yet" });
	});
	it("archived, graduated and container items carry no button", () => {
		for (const it of [{ kind: "feature", stage: "shipped", archived: true }, { kind: "feature", stage: "shipped", graduated: true }, { kind: "feature", stage: "shipped", container: true }, { kind: "task", stage: "shipped", graduated: true }, { kind: "idea", stage: "shipped" }]) {
			assert.equal(graduateState(it, [{ stage: "shipped" }]).show, false, JSON.stringify(it));
		}
	});
	const inbox = { container: true };
	it("a done task, issue or spike under the Inbox or with no parent is ready", () => {
		for (const kind of ["task", "issue", "spike"]) {
			assert.deepEqual(graduateState({ kind, stage: "shipped" }, null, inbox), { show: true, ready: true, reason: "" }, `${kind} in the Inbox`);
			assert.deepEqual(graduateState({ kind, stage: "live" }, null, null), { show: true, ready: true, reason: "" }, `${kind} loose`);
		}
	});
	it("a task still open shows no button: the server reads 'not shipped yet' and a button on every open Inbox task is noise", () => {
		assert.deepEqual(graduateState({ kind: "task", stage: "in_build" }, null, inbox), { show: false, ready: false, reason: "" });
	});
	it("a done task inside a normal feature shows no button: it graduates with its feature", () => {
		assert.equal(graduateState({ kind: "task", stage: "shipped" }, null, { container: false }).show, false);
	});
	it("an initiative is ready when all its features graduated, and counts the ones that did not", () => {
		const i = { kind: "initiative", stage: "in_build" };
		assert.deepEqual(graduateState(i, [{ kind: "feature", stage: "shipped", archived: true, graduated: true }, { kind: "feature", stage: "shipped", archived: true, graduated: true }]), { show: true, ready: true, reason: "" });
		assert.deepEqual(graduateState(i, [{ kind: "feature", stage: "shipped", archived: true, graduated: true }, { kind: "feature", stage: "shipped" }]), { show: true, ready: false, reason: "1 feature not graduated" });
		assert.deepEqual(graduateState(i, []), { show: true, ready: false, reason: "no features yet" });
	});
	it("a standing initiative shows no button", () => {
		assert.equal(graduateState({ kind: "initiative", stage: "in_build", standing: true }, [{ kind: "feature", stage: "shipped", archived: true, graduated: true }]).show, false);
	});
});

describe("graduationWolf", () => {
	const wolves = [{ name: "alpha", status: "online" }, { name: "lib", status: "online" }, { name: "forge", status: "offline" }];
	it("the assignee runs it when it is an online wolf", () => {
		assert.deepEqual(graduationWolf("alpha", wolves), { kind: "assignee", wolf: "alpha" });
	});
	it("an offline assignee, a person or nobody means the owner picks among the online wolves", () => {
		for (const a of ["forge", "howler", undefined]) assert.deepEqual(graduationWolf(a, wolves), { kind: "pick", online: ["alpha", "lib"] });
		assert.deepEqual(graduationWolf("alpha", []), { kind: "pick", online: [] });
		// a busy wolf (mid-turn) still runs the graduation
		assert.deepEqual(graduationWolf("howler", [{ name: "howler", status: "busy" }]), { kind: "assignee", wolf: "howler" });
	});
});

describe("work table rows", () => {
	const wi = (id: string, kind: string, over: Partial<WorkListItem> = {}): WorkListItem => ({ id, title: id, kind, stage: "plan", domain: "d", dependsOn: [], ...over });
	it("judges readiness on all the tasks, even when a search prunes some", () => {
		const items = [wi("f", "feature", { stage: "in_build" }), wi("a", "task", { partOf: "f", stage: "shipped" }), wi("b", "task", { partOf: "f", stage: "plan", title: "zebra" })];
		const t = buildWorkTable(items, { query: "a" });
		const row = t.groups[0]!.children[0]!;
		assert.deepEqual(row.graduate, { show: true, ready: false, reason: "1 task open" });
	});
	it("shows Graduate on a done Inbox task, a done loose task and a fully graduated initiative, not on a task inside a feature", () => {
		const items = [
			wi("inbox", "feature", { container: true, title: "Inbox" }),
			wi("t1", "task", { partOf: "inbox", stage: "shipped" }),
			wi("t2", "task", { partOf: "inbox", stage: "plan" }),
			wi("t3", "task", { stage: "shipped" }),
			wi("f", "feature", { stage: "in_build" }),
			wi("t4", "task", { partOf: "f", stage: "shipped" }),
			wi("i1", "initiative", { stage: "in_build" }),
			wi("i1f", "feature", { partOf: "i1", stage: "shipped", archived: true, graduated: "2026-11-01" }),
			wi("i2", "initiative", { stage: "in_build" }),
			wi("i2f", "feature", { partOf: "i2", stage: "shipped" }),
		];
		const rows = new Map<string, { graduate: unknown }>();
		const walk = (r: { key: string; graduate: unknown; children: never[] }) => (rows.set(r.key, r), r.children.forEach(walk));
		buildWorkTable(items).groups.forEach((g) => walk(g as never));
		assert.deepEqual(rows.get("t1")!.graduate, { show: true, ready: true, reason: "" });
		assert.equal((rows.get("t2")!.graduate as { show: boolean }).show, false);
		assert.deepEqual(rows.get("t3")!.graduate, { show: true, ready: true, reason: "" });
		assert.equal((rows.get("t4")!.graduate as { show: boolean }).show, false);
		assert.deepEqual(rows.get("i1")!.graduate, { show: true, ready: true, reason: "" });
		assert.deepEqual(rows.get("i2")!.graduate, { show: true, ready: false, reason: "1 feature not graduated" });
		assert.equal((rows.get("no-initiative")!.graduate as { show: boolean }).show, false, "the Inbox group itself has no button");
	});
});

// ---- fixtures ----------------------------------------------------------------------

const item = (id: string, kind: string, over: Partial<WorkListItem> = {}): WorkListItem => ({ id, title: id.toUpperCase(), kind, stage: "plan", domain: "wolfpack", dependsOn: [], ...over });
// Loose features (the Inbox group): READY has all tasks shipped, BUSY has 2 open, OFF is ready but assigned to an offline wolf.
const ITEMS: WorkListItem[] = [
	item("ready", "feature", { stage: "shipped", assignee: "alpha", title: "Ready feature" }),
	item("r1", "task", { partOf: "ready", stage: "shipped" }),
	item("r2", "task", { partOf: "ready", stage: "shipped" }),
	item("busy", "feature", { stage: "in_build", assignee: "alpha", title: "Busy feature" }),
	item("b1", "task", { partOf: "busy", stage: "shipped" }),
	item("b2", "task", { partOf: "busy", stage: "in_build" }),
	item("b3", "task", { partOf: "busy", stage: "plan" }),
	item("off", "feature", { stage: "shipped", assignee: "forge", title: "Offline owner" }),
	item("o1", "task", { partOf: "off", stage: "shipped" }),
];
const WOLVES = [{ name: "alpha", status: "online" }, { name: "lib", status: "online" }, { name: "forge", status: "offline" }];

const PREVIEW: GraduationPreview = {
	itemId: "ready",
	kind: "feature",
	title: "Ready feature",
	domain: "wolfpack",
	contributions: [
		{ id: "ready", title: "How caching works", summary: "Lookups are cached.", body: "## How\n\nCached for **five minutes**.", initiative: false, history: [] },
		{ id: "ready~two", title: "Second entry", summary: "More.", body: "Another body.", initiative: false, history: [] },
	],
	foldedObservations: 3,
	warnings: ["Totals value 42 not carried over", "a secret was redacted"],
	archive: [{ id: "ready", title: "Ready feature" }, { id: "r1", title: "R1" }, { id: "r2", title: "R2" }],
	token: "abcdef012345",
	createdAt: "2026-10-28T12:00:00.000Z",
	readiness: { ready: true },
};
const RESULT: GraduationResult = { graduated: false, requestId: "req-1", status: "filed", entries: ["ready", "ready~two"], archived: ["ready", "r1", "r2"], lateFolded: 0, unbound: 1, closedThreads: [] };

const OBS: GraduationObservations = { total: 5, byWork: [{ id: "r1", title: "R1", count: 3 }, { id: "r2", title: "R2", count: 2 }] };
const job = (kind: "preview" | "confirm") => ({ jobId: `j-${kind}`, kind, state: "running" as const, startedAt: "2026-10-28T12:00:00.000Z" });

/** A wolf that runs jobs in the background: a start answers at once, the status says running for `runningPolls` reads, then the outcome. */
interface FakeGraduate extends GraduateClient {
	starts: { kind: "preview" | "confirm"; wolf: string; id: string; token?: string }[];
	/** Request ids this console approved. */
	approved: string[];
	approveResult: KbResult<unknown>;
	/** What re-reading the request answers (default: still pending). */
	requestResult: KbResult<{ request: { id: string; status: "pending" | "approved" | "rejected" } }>;
	statusCalls: number;
	runningPolls: number;
	/** What the first status read says before any start (a job the wolf already holds). */
	initial: GraduationStatus;
	observationsResult: KbResult<GraduationObservations>;
	startPreviewResult: KbResult<ReturnType<typeof job>> | null;
	previewOutcome: GraduationStatus;
	confirmOutcome: GraduationStatus;
}
const fakeGraduate = (over: Partial<FakeGraduate> = {}): FakeGraduate => {
	const running = new Map<string, { kind: "preview" | "confirm"; polls: number }>();
	const g: FakeGraduate = {
		starts: [],
		approved: [],
		approveResult: { ok: true, data: {} },
		requestResult: { ok: true, data: { request: { id: "req-1", status: "pending" } } },
		request: async () => g.requestResult,
		approve: async (rid) => {
			g.approved.push(rid);
			return g.approveResult;
		},
		statusCalls: 0,
		runningPolls: 1,
		initial: { state: "none" },
		observationsResult: { ok: true, data: OBS },
		startPreviewResult: null,
		previewOutcome: { state: "preview_ready", preview: PREVIEW },
		confirmOutcome: { state: "graduated", jobId: "j-confirm", result: RESULT },
		wolves: async () => WOLVES,
		startPreview: async (wolf, id) => {
			g.starts.push({ kind: "preview", wolf, id });
			if (g.startPreviewResult) return g.startPreviewResult;
			running.set(id, { kind: "preview", polls: 0 });
			return { ok: true, data: job("preview") };
		},
		startConfirm: async (wolf, id, token) => {
			g.starts.push({ kind: "confirm", wolf, id, token });
			running.set(id, { kind: "confirm", polls: 0 });
			return { ok: true, data: job("confirm") };
		},
		status: async (_wolf, id) => {
			g.statusCalls++;
			const j = running.get(id);
			if (!j) return { ok: true, data: g.initial };
			if (j.polls++ < g.runningPolls) return { ok: true, data: { state: "running", jobId: `j-${j.kind}`, kind: j.kind, startedAt: "2026-10-28T12:00:00.000Z" } };
			return { ok: true, data: j.kind === "preview" ? g.previewOutcome : g.confirmOutcome };
		},
		observations: async () => g.observationsResult,
		...over,
	};
	return g;
};
const fakeWork = (): WorkClient & { lists: number } => {
	const w = {
		lists: 0,
		domains: async () => [{ name: "wolfpack", label: "Wolfpack" }],
		list: async () => (w.lists++, { ok: true as const, data: { items: ITEMS } }),
	};
	return w;
};

// ---- harness -------------------------------------------------------------------------

let root: Root | null = null;
beforeEach(() => {
	store.clear();
	clearPaneCache();
	graduateStore.reset();
	graduateStore.pollMs = 5;
});
afterEach(() => {
	graduateStore.reset(); // stop any poller still looping on a never-finishing fake job, or the run never exits
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 15)); });
/** Wait (inside act) until the DOM says so. */
const until = async (what: string, cond: () => boolean) => {
	for (let i = 0; i < 200; i++) {
		if (cond()) return;
		await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
	}
	assert.fail(`timed out waiting for ${what}`);
};
const phase = (id: string) => q(id)?.getAttribute("data-phase") ?? null;
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const qa = (sel: string) => [...document.querySelectorAll(sel)] as HTMLElement[];
const click = (el: Element) => act(async () => { el.dispatchEvent(Object.assign(new dom.window.Event("click", { bubbles: true, cancelable: true }), { detail: 1 })); });
const change = (el: HTMLElement, props: object) =>
	act(async () => {
		const key = Object.keys(el).find((k) => k.startsWith("__reactProps"))!;
		(el as unknown as Record<string, { onChange(e: unknown): void }>)[key]!.onChange({ target: props });
	});
const mountEl = async (el: React.ReactElement) => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(el));
};
const openList = async (graduate: GraduateClient, work = fakeWork()) => {
	await mountEl(
		<FakeNav start="/work">
			<WorkList client={work} graduate={graduate} />
			<GraduateToasts />
		</FakeNav>,
	);
	await settle();
	await click(q("work-toggle-no-initiative")!); // open the Inbox group
	return work;
};

// ---- Work list ------------------------------------------------------------------------


describe("Work list: the Graduate button", () => {
	it("a ready feature has the button; a feature that is not ready has none, and its stage cell says why", async () => {
		await openList(fakeGraduate());
		assert.ok(q("work-graduate-ready"));
		assert.equal(q("work-graduate-busy"), null);
		assert.match(q("work-stage-busy")!.getAttribute("title") ?? "", /not ready to graduate: 2 tasks open/);
	});
	it("tasks and groups carry no button", async () => {
		await openList(fakeGraduate());
		assert.deepEqual(qa('[data-testid^="work-graduate-"]').map((b) => b.getAttribute("data-testid")).sort(), ["work-graduate-off", "work-graduate-ready"]);
	});
	it("the click prepares the preview on the assignee and does not also select the row", async () => {
		const g = fakeGraduate({ runningPolls: 0 });
		await openList(g);
		const expanded = () => q("work-row-ready")!.getAttribute("aria-expanded");
		const before = expanded();
		await click(q("work-graduate-ready")!);
		await until("the popover", () => q("graduate-popover") !== null);
		assert.deepEqual(g.starts, [{ kind: "preview", wolf: "alpha", id: "ready" }]);
		assert.equal(expanded(), before);
		assert.equal(q("work-reader"), null);
	});
});


// ---- Graph pane -------------------------------------------------------------------------

const w = (id: string, workKind: string, stage: string, label = id) => ({ id: `work:${id}`, kind: "work" as const, label, depth: 3, domain: "d", workKind, stage, assignee: "alpha", updated: "2026-10-27" });
const graph: KbGraph = {
	nodes: [{ id: "dom:d", kind: "domain", label: "D", depth: 0, domain: "d" }, { id: "fac:d", kind: "factory", label: "Factory", depth: 1, domain: "d" }, w("RDY", "feature", "shipped", "Ready one"), w("OPN", "feature", "in_build", "Open one"), w("tk", "task", "shipped"), w("lt", "task", "shipped"), w("it", "task", "shipped")],
	edges: [],
	layers: { archivedWork: false, denTopics: false },
	domain: null,
	domains: [{ name: "d", label: "D" }],
	generated: "2026-10-28T00:00:00.000Z",
};
const records: Record<string, unknown> = {
	RDY: { id: "RDY", title: "Ready one", kind: "feature", stage: "shipped", domain: "d", plan: "# R", record: "", children: [{ id: "a", title: "A", kind: "task", stage: "shipped", dependsOn: [] }, { id: "b", title: "B", kind: "task", stage: "shipped", dependsOn: [] }] },
	OPN: { id: "OPN", title: "Open one", kind: "feature", stage: "in_build", domain: "d", plan: "# O", record: "", children: [{ id: "a", title: "A", kind: "task", stage: "shipped", dependsOn: [] }, { id: "b", title: "B", kind: "task", stage: "plan", dependsOn: [] }, { id: "c", title: "C", kind: "task", stage: "plan", dependsOn: [] }] },
	tk: { id: "tk", title: "tk", kind: "task", stage: "shipped", domain: "d", partOf: "OPN", plan: "# T", record: "" },
	lt: { id: "lt", title: "lt", kind: "task", stage: "shipped", domain: "d", plan: "# T", record: "" },
	it: { id: "it", title: "it", kind: "task", stage: "shipped", domain: "d", partOf: "INBOX", plan: "# T", record: "" },
	INBOX: { id: "INBOX", title: "Inbox", kind: "feature", stage: "plan", domain: "d", container: true, plan: "", record: "" },
};
let recordReads = 0;
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
globalThis.fetch = (async (url: string) => {
	if (url === "/api/wolves") return json(200, { wolves: [{ id: "1", name: "lib", host: "h", status: "online", librarian: true }, { id: "2", name: "alpha", host: "h", status: "online" }] });
	const rec = /\/work\/([^/]+)\/record$/.exec(url);
	if (rec) recordReads++;
	if (rec) return records[rec[1]!] ? json(200, records[rec[1]!]) : json(404, { error: "nope" });
	return json(404, { error: "unmocked " + url });
}) as typeof fetch;

const mountPane = async (target: string, g: GraduateClient) => {
	const card = describeNode(graph, `work:${target}`) as NodeCard;
	await mountEl(<GraphPane card={card} onClose={() => {}} onFocus={() => {}} onSelectNode={() => {}} onNavigate={() => {}} graduate={g} />);
	await settle();
};

describe("graph pane: the Graduate button", () => {
	it("a ready feature prepares the preview and opens the popover; Cancel sends nothing", async () => {
		const g = fakeGraduate({ runningPolls: 0 });
		await mountPane("RDY", g);
		await click(q("pane-graduate")!);
		await until("the popover", () => q("graduate-popover") !== null);
		assert.deepEqual(g.starts, [{ kind: "preview", wolf: "alpha", id: "RDY" }]);
		assert.match(q("graduate-more")!.getAttribute("href") ?? "", /^\/work\/RDY\?view=graduation&wolf=alpha$/);
		await click(q("graduate-cancel")!);
		assert.equal(q("graduate-popover"), null);
	});
	it("a feature with open tasks has no button and says why", async () => {
		await mountPane("OPN", fakeGraduate());
		assert.equal(q("pane-graduate"), null);
		assert.match(q("pane-graduate-reason")!.textContent!, /2 tasks open/);
	});
	it("a done task inside a feature has no Graduate button; a done loose task or Inbox task does", async () => {
		await mountPane("tk", fakeGraduate());
		assert.equal(q("pane-graduate"), null);
		for (const id of ["lt", "it"]) {
			document.body.innerHTML = "";
			await act(async () => root?.unmount());
			await mountPane(id, fakeGraduate());
			assert.ok(q("pane-graduate"), id);
		}
	});
});

// ---- the store under bad weather ---------------------------------------------------------

describe("graduate store: jobs that cannot advance", () => {
	const T = { id: "ready", title: "Ready feature", assignee: "alpha" };
	const runningStatus = (kind: "preview" | "confirm"): KbResult<GraduationStatus> => ({ ok: true, data: { state: "running", jobId: "j", kind, startedAt: "2026-10-28T12:00:00.000Z" } });
	const wait = async (what: string, cond: () => boolean) => {
		for (let i = 0; i < 400; i++) {
			if (cond()) return;
			await new Promise((r) => setTimeout(r, 5));
		}
		assert.fail(`timed out waiting for ${what}`);
	};
	const phaseOf = () => graduateStore.get("ready")?.phase;
	/** Drive the store to Review on a client that previews fine. */
	const toReview = async (g: GraduateClient) => {
		await graduateStore.startPreview(g, T, "alpha");
		await wait("Review", () => phaseOf() === "ready");
	};
	afterEach(() => {
		graduateStore.deadlineMs = 10 * 60 * 1000;
	});

	it("a confirm refused as busy while a preview runs keeps polling that preview instead of hanging, and ends in Review", async () => {
		const base = fakeGraduate();
		await toReview(base);
		let reads = 0;
		const g = fakeGraduate({
			startConfirm: async () => ({ ok: false, reason: "unavailable", code: "busy", details: { kind: "preview" }, message: "thread a preview of this feature is busy" }),
			status: async () => (++reads < 3 ? runningStatus("preview") : { ok: true, data: { state: "preview_ready", jobId: "j", preview: PREVIEW } }),
		});
		await graduateStore.confirm(g, "ready");
		const cur = graduateStore.get("ready");
		assert.equal(cur?.phase, "previewing");
		assert.match((cur as { note?: string }).note ?? "", /waiting for the running preview to finish/);
		await wait("Review again", () => phaseOf() === "ready");
		assert.ok(reads >= 3);
	});
	it("a preview refused as busy while a confirm runs follows the confirm to the graduation", async () => {
		let reads = 0;
		const g = fakeGraduate({
			startPreview: async () => ({ ok: false, reason: "unavailable", code: "busy", details: { kind: "confirm" }, message: "thread a confirm of this feature is busy" }),
			status: async () => (++reads < 2 ? runningStatus("confirm") : { ok: true, data: { state: "graduated", jobId: "j", result: RESULT } }),
		});
		await graduateStore.startPreview(g, T, "alpha");
		assert.equal(phaseOf(), "graduating");
		await wait("done", () => graduateStore.getDone().length === 1);
		assert.equal(phaseOf(), undefined);
	});
	it("a start that answers a job of the other kind is not polled as its own: it is followed as what it is", async () => {
		const g = fakeGraduate({
			startPreview: async () => ({ ok: true, data: job("confirm") }),
			status: async () => ({ ok: true, data: { state: "graduated", jobId: "j-confirm", result: RESULT } }),
		});
		await graduateStore.startPreview(g, T, "alpha");
		await wait("done", () => graduateStore.getDone().length === 1);
	});
	it("preview_ready while graduating (a failed confirm left its preview valid) goes back to Review", async () => {
		const base = fakeGraduate();
		await toReview(base);
		const g = fakeGraduate({
			startConfirm: async () => ({ ok: true, data: job("confirm") }),
			status: async () => ({ ok: true, data: { state: "preview_ready", jobId: "j", preview: PREVIEW } }),
		});
		await graduateStore.confirm(g, "ready");
		await wait("Review", () => phaseOf() === "ready");
	});
	it("stops polling after 5 failed status reads in a row, with the error", async () => {
		let reads = 0;
		const g = fakeGraduate({ status: async () => (reads++, { ok: false, reason: "error", message: "network down" }) });
		await graduateStore.startPreview(g, T, "alpha");
		await wait("the error", () => phaseOf() === "error");
		const calls = reads;
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(calls, 5);
		assert.equal(reads, 5, "no further reads");
		assert.equal((graduateStore.get("ready") as { message: string }).message, "network down");
	});
	it("a status refused because the thread is running ends at once with the calm hint, not after 5 failed reads", async () => {
		let reads = 0;
		const g = fakeGraduate({ status: async () => (reads++, { ok: false, reason: "error", code: "thread_running", message: "thread still running: a turn is in progress" }) });
		await graduateStore.startPreview(g, T, "alpha");
		await wait("the error", () => phaseOf() === "error");
		assert.equal(reads, 1);
		assert.equal((graduateStore.get("ready") as { message: string }).message, "Thread still running: graduate once it is idle");
	});
	it("a status read that never settles times out and counts as a failed read", async () => {
		graduateStore.readTimeoutMs = 10;
		let reads = 0;
		const g = fakeGraduate({ status: () => (reads++, new Promise(() => {})) });
		try {
			await graduateStore.startPreview(g, T, "alpha");
			await wait("the error", () => phaseOf() === "error");
			assert.equal(reads, 5);
			assert.match((graduateStore.get("ready") as { message: string }).message, /timed out/);
		} finally {
			graduateStore.readTimeoutMs = 15_000;
		}
	});
	it("a busy answer without details falls back to the other kind instead of guessing from the words", async () => {
		const g = fakeGraduate({
			startPreview: async () => ({ ok: false, reason: "unavailable", code: "busy", message: "a preview mentioned in prose" }),
			status: async () => runningStatus("confirm"),
		});
		await graduateStore.startPreview(g, T, "alpha");
		assert.equal(phaseOf(), "graduating");
	});
	it("a failed wolves() read is not cached for the next recover", async () => {
		let calls = 0;
		const g = fakeGraduate({ wolves: async () => { if (calls++ === 0) throw new Error("down"); return WOLVES; }, initial: { state: "preview_ready", preview: PREVIEW } });
		await graduateStore.recover(g, T);
		assert.equal(graduateStore.get("ready"), undefined);
		await graduateStore.recover(g, T);
		assert.equal(graduateStore.get("ready")?.phase, "ready");
	});
	it("a status read that throws counts as a failed read, never as an unhandled rejection", async () => {
		const g = fakeGraduate({ status: async () => { throw new Error("socket hang up"); } });
		await graduateStore.startPreview(g, T, "alpha");
		await wait("the error", () => phaseOf() === "error");
		assert.match((graduateStore.get("ready") as { message: string }).message, /socket hang up/);
	});
	it("a start that throws is an error on the button", async () => {
		const g = fakeGraduate({ startPreview: async () => { throw new Error("fetch failed"); } });
		await graduateStore.startPreview(g, T, "alpha");
		assert.equal(phaseOf(), "error");
		assert.match((graduateStore.get("ready") as { message: string }).message, /fetch failed/);
	});
	it("a lost job (the wolf answers none) is an error with Retry, not an endless loader", async () => {
		const g = fakeGraduate({ status: async () => ({ ok: true, data: { state: "none" } }) });
		await graduateStore.startPreview(g, T, "alpha");
		await wait("the error", () => phaseOf() === "error");
		assert.match((graduateStore.get("ready") as { message: string }).message, /lost the graduation job/);
		assert.equal(graduateStore.retry("ready"), "graduate");
	});
	it("a job that never finishes ends in an error at the deadline", async () => {
		graduateStore.deadlineMs = 40;
		let reads = 0;
		const g = fakeGraduate({ status: async () => (reads++, runningStatus("preview")) });
		await graduateStore.startPreview(g, T, "alpha");
		await wait("the deadline", () => phaseOf() === "error");
		assert.match((graduateStore.get("ready") as { message: string }).message, /did not finish/);
		const calls = reads;
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(reads, calls, "the poll stopped");
	});
});

describe("graduate store: an approval the hub finished after the console gave up", () => {
	const T = { id: "ready", title: "Ready feature", assignee: "alpha" };
	const wait = async (what: string, cond: () => boolean) => {
		for (let i = 0; i < 400; i++) {
			if (cond()) return;
			await new Promise((r) => setTimeout(r, 5));
		}
		assert.fail(`timed out waiting for ${what}`);
	};
	/** Preview, then confirm, on `g`; resolves once the job left `graduating`. */
	const runConfirm = async (g: GraduateClient) => {
		graduateStore.reset();
		await graduateStore.startPreview(g, T, "alpha");
		await wait("Review", () => graduateStore.get("ready")?.phase === "ready");
		await graduateStore.confirm(g, "ready");
		await wait("the outcome", () => graduateStore.get("ready")?.phase !== "graduating");
	};
	const timeout: KbResult<unknown> = { ok: false, reason: "error", message: "The hub did not answer within 5000ms", code: "error" };
	const signalled: string[] = [];
	let off = () => {};
	beforeEach(() => {
		signalled.length = 0;
		off = onGraduated((id) => signalled.push(id));
	});
	afterEach(() => off());

	it("an approve that failed but whose request the hub says is approved is a success, not an error", async () => {
		const g = fakeGraduate({ approveResult: timeout, requestResult: { ok: true, data: { request: { id: "req-1", status: "approved" } } } });
		await runConfirm(g);
		assert.equal(graduateStore.get("ready"), undefined);
		assert.deepEqual(graduateStore.getDone().map((d) => d.id), ["ready"]);
		assert.deepEqual(signalled, ["ready"]);
	});
	it("an 'already approved' answer to approve is a success", async () => {
		const g = fakeGraduate({ approveResult: { ok: false, reason: "error", code: "invalid_request", message: "request req-1 is already approved" } });
		await runConfirm(g);
		assert.equal(graduateStore.get("ready"), undefined);
		assert.deepEqual(signalled, ["ready"]);
	});
	it("a failed approve of a request still pending stays an error that says it is still pending and where to approve it", async () => {
		const g = fakeGraduate({ approveResult: timeout });
		await runConfirm(g);
		const cur = graduateStore.get("ready") as { phase: string; message: string };
		assert.equal(cur.phase, "error");
		assert.match(cur.message, /still pending/);
		assert.match(cur.message, /Needs-you/);
		assert.deepEqual(signalled, []);
	});
	it("a successful graduation drops the failed-confirm banner of the earlier attempt", async () => {
		const g = fakeGraduate({ confirmOutcome: { state: "preview_ready", jobId: "j", preview: PREVIEW, lastError: { kind: "confirm", code: "engine_error", message: "model exploded" } } });
		await runConfirm(g);
		assert.equal((graduateStore.get("ready") as { lastError?: unknown }).lastError !== undefined, true);
		g.confirmOutcome = { state: "graduated", jobId: "j", result: RESULT };
		await graduateStore.confirm(g, "ready");
		await wait("done", () => graduateStore.getDone().length === 1);
		assert.equal(graduateStore.get("ready"), undefined);
		g.previewOutcome = { state: "preview_ready", jobId: "j", preview: PREVIEW };
		await graduateStore.startPreview(g, T, "alpha");
		await wait("Review", () => graduateStore.get("ready")?.phase === "ready");
		assert.equal((graduateStore.get("ready") as { lastError?: unknown }).lastError, undefined);
	});
});

describe("graduate store: recover", () => {
	const T = { id: "ready", title: "Ready feature", assignee: "alpha" };
	it("ignores a graduated or error status on purpose: nothing shows on page load", async () => {
		for (const initial of [{ state: "graduated", jobId: "j", result: RESULT }, { state: "error", jobId: "j", kind: "preview", code: "engine_error", message: "x" }] as GraduationStatus[]) {
			graduateStore.reset();
			await graduateStore.recover(fakeGraduate({ initial }), T);
			assert.equal(graduateStore.get("ready"), undefined, initial.state);
			assert.equal(graduateStore.getDone().length, 0);
		}
	});
	it("bails when the store was reset while it was waiting", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const g = fakeGraduate({ initial: { state: "preview_ready", preview: PREVIEW }, wolves: async () => (await gate, WOLVES) });
		const p = graduateStore.recover(g, T);
		graduateStore.reset();
		release();
		await p;
		assert.equal(graduateStore.get("ready"), undefined);
		// and a recover after the reset works again
		await graduateStore.recover(fakeGraduate({ initial: { state: "preview_ready", preview: PREVIEW } }), T);
		assert.equal(graduateStore.get("ready")?.phase, "ready");
	});
	it("picks up a running confirm and follows it", async () => {
		const g = fakeGraduate({ initial: { state: "running", jobId: "j", kind: "confirm", startedAt: "2026-10-28T12:00:00.000Z" } });
		await graduateStore.recover(g, T);
		assert.equal(graduateStore.get("ready")?.phase, "graduating");
	});
});
