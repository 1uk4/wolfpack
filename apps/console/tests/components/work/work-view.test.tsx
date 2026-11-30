/**
 * The Work view overlay (node test runner, linkedom, an injected fake client): is the /work page, opens items in the reader through ?item=, the remembered domain, expand/collapse, the gutter lanes, header sorting,
 * the search that auto-expands, the graduated toggle, refresh on focus.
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
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	KeyboardEvent: dom.window.KeyboardEvent,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	self: globalThis, // next/link (the reader's Full page link) reads `self` when it mounts
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	localStorage: {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k),
	},
});

// linkedom's focus() does not move document.activeElement: track it here (compared by testid, never by node).
let focusedEl: Element | null = null;
const focusedId = () => focusedEl?.getAttribute("data-testid") ?? null;
dom.window.HTMLElement.prototype.focus = function (this: Element) { focusedEl = this; };
Object.defineProperty(dom.document, "activeElement", { get: () => focusedEl });

const { WorkList, WORK_DOMAIN_KEY } = await import("../../../components/work/work-view.tsx");
const { WorkReaderHost } = await import("../../../components/work/work-reader.tsx");
const { FakeNav, currentUrl, historyBack, historyForward } = await import("../../helpers/fake-nav.tsx");
import type { WorkClient } from "../../../components/work/work-client.ts";
import type { WorkListItem } from "../../../src/core/kb/kb.ts";
import { NOTE_H, WORK_ROW_H } from "../../../src/core/work/work-connectors.ts";

const item = (id: string, kind: string, over: Partial<WorkListItem> = {}): WorkListItem => ({ id, title: id.toUpperCase(), kind, stage: "plan", domain: "wolfpack", dependsOn: [], ...over });
const ITEMS: WorkListItem[] = [
	item("i1", "initiative", { title: "Phase 1" }),
	item("f1", "feature", { partOf: "i1", stage: "in_build", created: "2026-10-05", title: "Work view" }),
	item("t1", "task", { partOf: "f1", stage: "shipped", created: "2026-10-05" }),
	item("t2", "task", { partOf: "f1", stage: "in_build", dependsOn: ["t1"], created: "2026-10-06" }),
	item("t3", "task", { partOf: "f1", stage: "plan", dependsOn: ["t1", "t2"], created: "2026-10-07" }),
	item("f2", "feature", { partOf: "i1", stage: "shipped", created: "2026-10-02", title: "Graduate", dependsOn: ["f1"] }),
	item("f3", "feature", { stage: "plan", created: "2026-10-09", title: "Loose feature" }),
];
const GRADUATED: WorkListItem[] = [item("old", "feature", { stage: "archived", graduated: "2026-10-03", title: "Old one", created: "2026-09-01" })];

interface Fake extends WorkClient { calls: { domain: string; graduated: boolean }[]; items: WorkListItem[] }
const fake = (over: Partial<Fake> = {}): Fake => {
	const f: Fake = {
		calls: [],
		items: ITEMS,
		domains: async () => [{ name: "wolfpack", label: "Wolfpack" }, { name: "acme", label: "Acme" }],
		list: async (domain, graduated) => {
			f.calls.push({ domain, graduated });
			return { ok: true, data: { items: graduated ? [...f.items, ...GRADUATED] : f.items } };
		},
		...over,
	};
	return f;
};

let root: Root | null = null;
beforeEach(() => {
	store.clear();
	// the reader's WorkItemPage fetches; nothing is online in these tests
	(globalThis as Record<string, unknown>).fetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" });
});
afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const mount = async (client: WorkClient, start = "/work", extra: { undoMs?: number } = {}) => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			<FakeNav start={start}>
				<WorkList client={client} {...extra} />
				<WorkReaderHost />
			</FakeNav>,
		);
	});
};
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const qa = (sel: string) => [...document.querySelectorAll(sel)] as HTMLElement[];
const click = (el: Element) => act(async () => { el.dispatchEvent(Object.assign(new dom.window.Event("click", { bubbles: true, cancelable: true }), { detail: 1 })); });
const change = (el: HTMLElement, props: object) =>
	act(async () => {
		const key = Object.keys(el).find((k) => k.startsWith("__reactProps"))!;
		(el as unknown as Record<string, { onChange(e: unknown): void }>)[key]!.onChange({ target: props });
	});
const open = async (client: WorkClient = fake()) => {
	await mount(client);
	await settle();
};
/** Calls a React handler (onDragStart, onDrop…) on the element directly. */
const fire = (el: HTMLElement, name: string) => act(async () => {
	const key = Object.keys(el).find((k) => k.startsWith("__reactProps"))!;
	(el as unknown as Record<string, Record<string, (e: unknown) => void>>)[key]![name]!({ preventDefault() {}, stopPropagation() {}, dataTransfer: { setData() {} } });
});
const rows = () => qa('[data-testid^="work-row-"]').map((r) => r.getAttribute("data-testid")!.slice("work-row-".length));

describe("the Work page", () => {
	it("a warm mount renders the stored list on the first render, with no loading state, while the revalidating read is still pending", async () => {
		const client: WorkClient = {
			async domains() { return [{ name: "wolfpack", label: "Wolfpack" }]; },
			peek: () => ITEMS,
			list: () => new Promise(() => {}),
		};
		await mount(client);
		assert.equal(q("work-loading"), null);
		assert.ok(rows().includes("i1"));
	});
	it("the mount read accepts a stored list up to the poll interval old; a focus refresh always revalidates", async () => {
		const ages: (number | undefined)[] = [];
		const client: WorkClient = {
			async domains() { return [{ name: "wolfpack", label: "Wolfpack" }]; },
			async list(_d, _g, maxAgeMs) { ages.push(maxAgeMs); return { ok: true, data: { items: [] } } as never; },
		};
		await open(client);
		await act(async () => void window.dispatchEvent(new dom.window.Event("focus")));
		await settle();
		assert.deepEqual(ages.slice(0, 2), [30_000, 0]);
	});
	it("renders the list on its own: no graph, no overlay shell, no layout toggle or resize handle", async () => {
		await open();
		assert.ok(q("work-view"));
		assert.equal(q("graph-placeholder"), null);
		assert.equal(q("work-layout-toggle"), null);
		assert.equal(q("work-resize"), null);
		assert.equal(q("work-close"), null);
		assert.equal(q("work-reader"), null);
	});
});

describe("opening an item", () => {
	it("a row click pushes ?item=<id> and shows the reader; the list stays mounted", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		assert.equal(q("work-reader"), null);
		await click(q("work-open-f1")!);
		assert.equal(currentUrl(), "/work?item=f1");
		assert.equal(q("work-reader")!.getAttribute("data-work"), "f1");
		assert.ok(q("work-row-f1"), "the list is still there under the reader");
	});
	it("tapping a row with children toggles it (like the chevron); Open opens the reader and does not toggle", async () => {
		await open();
		const row = q("work-row-i1")!;
		assert.equal(row.getAttribute("aria-expanded"), "false");
		await click(row);
		assert.equal(row.getAttribute("aria-expanded"), "true");
		assert.ok(q("work-row-f1"));
		assert.equal(q("work-reader"), null, "a tap on a row with children does not open the reader");
		await click(row);
		assert.equal(row.getAttribute("aria-expanded"), "false");
		await click(row);
		await click(q("work-open-i1")!);
		assert.equal(q("work-reader")!.getAttribute("data-work"), "i1");
		assert.equal(q("work-row-i1")!.getAttribute("aria-expanded"), "true", "Open left the row as it was");
		assert.equal(q("work-open-i1")!.getAttribute("aria-label"), "Open Phase 1");
	});
	it("Enter and Space on a focused row toggle it", async () => {
		await open();
		const row = q("work-row-i1")!;
		const key = (k: string) => act(async () => { row.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: k })); });
		await key("Enter");
		assert.equal(row.getAttribute("aria-expanded"), "true");
		await key(" ");
		assert.equal(row.getAttribute("aria-expanded"), "false");
	});
	it("the expander does not open the reader", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		assert.equal(q("work-reader"), null);
		assert.equal(currentUrl(), "/work");
	});
	it("closing (X, Esc or Back) restores the list exactly: expanded rows, search, domain, sort", async () => {
		const c = fake();
		await open(c);
		await change(q("work-domain")!, { value: "acme" });
		await settle();
		await click(q("work-toggle-i1")!);
		await click(q("work-toggle-f1")!);
		const before = rows();
		const esc = () => act(async () => {
			const ev = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(ev, "key", { value: "Escape" });
			window.dispatchEvent(ev);
		});
		for (const how of ["x", "esc", "back"] as const) {
			await click(q("work-row-t2")!);
			assert.ok(q("work-reader"), how);
			if (how === "x") await click(q("work-reader-close")!);
			else if (how === "esc") await esc();
			else await act(async () => historyBack());
			assert.equal(q("work-reader"), null, how);
			assert.equal(currentUrl(), "/work", how);
			assert.deepEqual(rows(), before, how);
			assert.equal((q("work-domain") as HTMLSelectElement).value, "acme", how);
		}
	});
	it("Forward re-opens the reader; /work?item=<id> opened directly shows it, and closing a deep link replaces the URL", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		await click(q("work-open-f1")!);
		await act(async () => historyBack());
		assert.equal(q("work-reader"), null);
		await act(async () => historyForward());
		assert.equal(q("work-reader")!.getAttribute("data-work"), "f1");
		await act(async () => root?.unmount());
		document.body.innerHTML = "";
		await mount(fake(), "/work?item=zz");
		await settle();
		assert.equal(q("work-reader")!.getAttribute("data-work"), "zz");
		await click(q("work-reader-close")!);
		assert.equal(currentUrl(), "/work");
		assert.equal(q("work-reader"), null);
	});
	it("Esc with the reader closed does nothing to the list", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		await act(async () => {
			const ev = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(ev, "key", { value: "Escape" });
			window.dispatchEvent(ev);
		});
		assert.ok(q("work-view"));
		assert.deepEqual(rows(), ["i1", "f1", "f2", "no-initiative"]);
	});
});

describe("domain", () => {
	it("starts on wolfpack, lists the client's domains, and fetches that domain", async () => {
		const c = fake();
		await open(c);
		const sel = q("work-domain") as HTMLSelectElement;
		assert.equal(sel.value, "wolfpack");
		assert.deepEqual(qa('[data-testid="work-domain"] option').map((o) => o.textContent), ["Wolfpack", "Acme"]);
		assert.deepEqual(c.calls[0], { domain: "wolfpack", graduated: true });
	});
	it("remembers the choice in localStorage and starts there next time", async () => {
		const c = fake();
		await open(c);
		await change(q("work-domain")!, { value: "acme" });
		await settle();
		assert.equal(store.get(WORK_DOMAIN_KEY), "acme");
		assert.equal(c.calls.at(-1)!.domain, "acme");
		await act(async () => root?.unmount());
		document.body.innerHTML = "";
		const c2 = fake();
		await open(c2);
		assert.equal((q("work-domain") as HTMLSelectElement).value, "acme");
		assert.equal(c2.calls[0]!.domain, "acme");
	});
});

describe("rows", () => {
	it("starts collapsed: only the initiative group and the Inbox", async () => {
		await open();
		assert.deepEqual(rows(), ["i1", "no-initiative"]);
	});
	it("expands and collapses groups, features and back", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		assert.deepEqual(rows(), ["i1", "f1", "f2", "no-initiative"]);
		await click(q("work-toggle-f1")!);
		assert.deepEqual(rows(), ["i1", "f1", "t1", "t2", "t3", "f2", "no-initiative"]);
		assert.equal(q("work-toggle-f1")!.getAttribute("aria-expanded"), "true");
		await click(q("work-toggle-i1")!);
		assert.deepEqual(rows(), ["i1", "no-initiative"]);
		await click(q("work-toggle-i1")!);
		assert.ok(rows().includes("t3"), "a reopened group remembers its feature was open");
	});
	it("has the columns Name, Status, Created and, last, Open; no Assignee, no separate Progress", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		assert.deepEqual(qa('[data-testid^="work-sort-"]').map((b) => b.textContent!.trim()), ["Name", "Status", "Created"]);
		const cells = [...q("work-row-f1")!.querySelectorAll('[data-testid]')].map((e) => e.getAttribute("data-testid")!);
		assert.ok(cells.indexOf("work-stage-f1") < cells.indexOf("work-open-f1"), "Open comes after Status");
		assert.equal(q("work-open-f1")!.parentElement!.nextElementSibling, null, "Open is the rightmost cell");
		assert.ok(q("work-stage-f1")!.parentElement!.contains(q("work-progress-f1")), "progress sits in the Status cell");
	});
	it("shows stage text via stageLabel, progress and created", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		assert.equal(q("work-stage-f2")!.textContent, "shipped · ready to graduate");
		assert.equal(q("work-stage-f1")!.textContent, "in build");
		assert.equal(q("work-progress-f1")!.textContent, "1/3 shipped");
		assert.ok(q("work-row-f1")!.textContent!.includes("2026-10-05"));
	});
	it("draws no inline dependency line: each item appears once, as a titled chip styled by stage", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		await click(q("work-toggle-f1")!);
		assert.equal(qa(".katex").length, 0);
		assert.equal(q("work-premise-t3-t1"), null);
		assert.equal(q("work-implies-t3"), null);
		assert.equal(q("work-chip-t3")!.getAttribute("data-chip-state"), "blocked");
		assert.equal(q("work-chip-f2")!.getAttribute("data-chip-state"), "ready");
		for (const id of ["f1", "t1", "t2", "t3", "f2"]) assert.equal(qa(`[data-testid="work-chip-${id}"]`).length, 1);
		assert.equal(q("work-row-t3")!.style.height, "32px");
	});
});

describe("gutter lanes", () => {
	const laneIds = () => qa('[data-testid^="work-lane-"]').filter((e) => e.tagName.toLowerCase() === "g").map((e) => e.getAttribute("data-testid")!.slice("work-lane-".length));
	it("collapsed groups draw no lanes; opening draws one per dependency, closing hides them again", async () => {
		await open();
		assert.deepEqual(laneIds(), []);
		assert.equal(q("work-lanes-i1"), null);
		await click(q("work-toggle-i1")!);
		assert.deepEqual(laneIds(), ["f1-f2"]);
		await click(q("work-toggle-f1")!);
		assert.deepEqual(laneIds().sort(), ["f1-f2", "t1-t2", "t1-t3", "t2-t3"]);
		await click(q("work-toggle-i1")!);
		assert.deepEqual(laneIds(), []);
	});
	it("a done dependent's lane is muted grey; an open one is the faint colour", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		await click(q("work-toggle-f1")!);
		const lane = (id: string) => q(`work-lane-${id}`)!;
		assert.equal(lane("f1-f2").getAttribute("data-lane-state"), "done"); // f2 is shipped
		assert.equal(lane("f1-f2").getAttribute("stroke"), "#7d8493");
		assert.equal(lane("t1-t2").getAttribute("data-lane-state"), "plain");
		assert.equal(lane("t1-t2").getAttribute("stroke"), "#8a93a6");
	});
	it("shows an out-of-parent dependency as a ↖ note", async () => {
		const c = fake();
		c.items = [...ITEMS, item("f4", "feature", { dependsOn: ["f2"], title: "Later" })];
		await open(c);
		await click(q("work-toggle-no-initiative")!);
		assert.equal(q("work-note-f4-f2")!.textContent, "↖ Graduate");
		assert.deepEqual(laneIds(), []);
	});
	it("link notes sit on the row's own line, inside the row, and the row is taller by exactly that line", async () => {
		const c = fake();
		c.items = [...ITEMS, item("f4", "feature", { dependsOn: ["f2", "f1"], title: "Later" })];
		await open(c);
		await click(q("work-toggle-no-initiative")!);
		const row = q("work-row-f4")!;
		const links = q("work-links-f4")!;
		assert.ok(row.contains(links));
		assert.equal(links.querySelectorAll('[data-testid^="work-note-f4-"]').length, 2);
		assert.equal(row.style.height, `${WORK_ROW_H + NOTE_H}px`);
		assert.equal(q("work-links-f3"), null, "a row without notes has no link line");
		assert.equal(q("work-row-f3")!.style.height, `${WORK_ROW_H}px`);
	});
});

describe("sorting", () => {
	it("defaults to stage order; a header click sorts by name, a second click flips it, with a chevron on the active column", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		assert.deepEqual(rows(), ["i1", "f1", "f2", "no-initiative"]); // in build, then shipped
		assert.equal(q("work-sort-stage")!.closest("[role=columnheader]")!.getAttribute("aria-sort"), "ascending");
		await click(q("work-sort-name")!);
		assert.deepEqual(rows(), ["i1", "f1", "f2", "no-initiative"]); // Graduate, Work view
		assert.equal(q("work-sort-name")!.closest("[role=columnheader]")!.getAttribute("aria-sort"), "ascending");
		assert.equal(q("work-sort-stage")!.closest("[role=columnheader]")!.getAttribute("aria-sort"), "none");
		assert.ok(q("work-sort-name")!.querySelector("svg"));
		await click(q("work-sort-name")!);
		assert.deepEqual(rows(), ["i1", "f1", "f2", "no-initiative"]);
		assert.equal(q("work-sort-name")!.closest("[role=columnheader]")!.getAttribute("aria-sort"), "descending");
	});
	it("created sorts newest first on its first click", async () => {
		await open();
		await click(q("work-toggle-i1")!);
		await click(q("work-sort-created")!);
		assert.deepEqual(rows(), ["i1", "f1", "f2", "no-initiative"]);
		await click(q("work-sort-created")!);
		assert.deepEqual(rows(), ["i1", "f1", "f2", "no-initiative"]);
	});
});

describe("search", () => {
	it("a match deep in the tree expands its ancestors and hides the rest; clearing returns the collapsed view", async () => {
		await open();
		await change(q("work-search")!, { value: "t3" });
		assert.deepEqual(rows(), ["i1", "f1", "t3"]);
		await change(q("work-search")!, { value: "" });
		assert.deepEqual(rows(), ["i1", "no-initiative"]);
	});
	it("matches stage text and says so when nothing matches", async () => {
		await open();
		await change(q("work-search")!, { value: "ready to graduate" });
		assert.deepEqual(rows(), ["i1", "f2"]);
		await change(q("work-search")!, { value: "zzzz" });
		assert.ok(q("work-empty")!.textContent!.includes("No matching work"));
	});
});

describe("graduated toggle, refresh and select", () => {
	it("graduated items are fetched always but hidden until the toggle shows them greyed", async () => {
		const c = fake();
		await open(c);
		assert.ok(!document.body.textContent!.includes("Old one"));
		await change(q("work-show-graduated")!, { checked: true });
		await settle();
		await click(q("work-toggle-no-initiative")!);
		assert.equal(q("work-row-old")!.getAttribute("data-graduated"), "true");
		assert.equal(q("work-row-f3")!.getAttribute("data-graduated"), null);
	});
	it("refetches when the window regains focus, keeping what is open", async () => {
		const c = fake();
		await open(c);
		await click(q("work-toggle-i1")!);
		const n = c.calls.length;
		c.items = [...ITEMS, item("f9", "feature", { partOf: "i1", stage: "in_build", title: "Fresh" })];
		await act(async () => { window.dispatchEvent(new dom.window.Event("focus")); });
		await settle();
		assert.equal(c.calls.length, n + 1);
		assert.ok(rows().includes("f9"));
		assert.ok(rows().includes("i1"));
	});
	it("shows the error when the first load fails, and keeps the list when a later refresh fails", async () => {
		let fail = true;
		const c = fake({ list: async () => (fail ? { ok: false, reason: "unavailable", message: "no Work API" } : { ok: true, data: { items: ITEMS } }) });
		await open(c);
		assert.ok(q("work-error")!.textContent!.includes("no Work API"));
		fail = false;
		await act(async () => { window.dispatchEvent(new dom.window.Event("focus")); });
		await settle();
		assert.equal(q("work-error"), null);
		fail = true;
		await act(async () => { window.dispatchEvent(new dom.window.Event("focus")); });
		await settle();
		assert.ok(rows().includes("i1"));
	});
});

describe("the assignee column", () => {
	const ok = async () => ({ ok: true as const, data: {} });
	const withOwner = (over: Partial<Fake> = {}) => fake({ assignees: async () => ({ ok: true, data: ["alpha", "luka"] }), assign: ok, ...over });
	const cell = (key: string) => q(`work-assignee-${key}`) as HTMLButtonElement;
	const optionKeys = (key: string) => qa(`[data-testid^="work-assignee-option-${key}-"]`).map((o) => o.getAttribute("data-testid")!.slice(`work-assignee-option-${key}-`.length));
	/** Open the row's assignee menu and pick a wolf, the way a click does. */
	const assignTo = async (key: string, wolf: string) => {
		await click(cell(key));
		await click(q(`work-assignee-option-${key}-${wolf}`)!);
	};
	const deferred = <T,>() => {
		let resolve!: (v: T) => void;
		const promise = new Promise<T>((r) => (resolve = r));
		return { promise, resolve };
	};
	const TREE = [
		item("f1", "feature", { assignee: "alpha", title: "F1" }),
		item("t1", "task", { partOf: "f1", assignee: "alpha" }),
		item("lt", "task", { assignee: "luka" }),
	];
	const openTree = async (c: Fake) => {
		await open(c);
		await click(q("work-toggle-no-initiative")!);
		await click(q("work-toggle-f1")!);
	};

	it("has an Assignee column between Name and Status; every row shows the wolf icon and name, a muted dash when unassigned; only features and loose tasks are buttons", async () => {
		await openTree(withOwner({ items: TREE.concat(item("nb", "task", { title: "NB" })) }));
		const heads = qa('[data-testid^="work-sort-"], [data-testid="work-header-assignee"]').map((h) => h.textContent!.trim());
		assert.deepEqual(heads, ["Name", "Assignee", "Status", "Created"]);
		assert.equal(cell("f1").textContent, "alpha");
		assert.equal(cell("f1").tagName, "BUTTON");
		assert.equal(cell("f1").querySelectorAll("svg").length, 2, "wolf icon + dropdown chevron");
		assert.equal(cell("lt").textContent, "luka");
		assert.equal(cell("nb").textContent, "—");
		assert.equal(cell("t1").tagName, "SPAN", "a feature's child task is static");
		assert.equal(cell("t1").textContent, "alpha");
		assert.equal(cell("t1").querySelectorAll("svg").length, 1);
	});
	it("an assignable assignee carries the accent colour and a dropdown chevron; a static one carries neither", async () => {
		await openTree(withOwner({ items: TREE }));
		assert.ok(cell("f1").className.split(" ").includes("text-primary"));
		assert.ok(q("work-assignee-chevron-f1"));
		assert.ok(!cell("t1").className.includes("text-primary"));
		assert.equal(q("work-assignee-chevron-t1"), null);
	});
	it("the menu lists the other wolves only; picking one assigns and closes it; Escape closes it without assigning", async () => {
		const calls: [string, string][] = [];
		await openTree(withOwner({ items: TREE, assign: async (id, w) => (calls.push([id, w]), { ok: true, data: {} }) }));
		assert.equal(q("work-assignee-menu-f1"), null);
		await click(cell("f1"));
		assert.ok(q("work-assignee-menu-f1"));
		assert.deepEqual(optionKeys("f1"), ["luka"]);
		await act(async () => { document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key: "Escape" })); });
		assert.equal(q("work-assignee-menu-f1"), null);
		assert.deepEqual(calls, []);
		await assignTo("f1", "luka");
		await settle();
		assert.deepEqual(calls, [["f1", "luka"]]);
		assert.equal(q("work-assignee-menu-f1"), null);
	});
	it("an outside click closes the menu", async () => {
		await openTree(withOwner({ items: TREE }));
		await click(cell("f1"));
		await act(async () => { document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })); });
		assert.equal(q("work-assignee-menu-f1"), null);
	});
	it("a refused change shows the hub's message on that row and leaves the old assignee", async () => {
		await openTree(withOwner({ items: TREE, assign: async () => ({ ok: false, reason: "error", message: 'unknown assignee "zed"' }) }));
		await assignTo("f1", "luka");
		await settle();
		assert.equal(q("work-assignee-error-f1")!.textContent, 'unknown assignee "zed"');
		assert.equal(q("work-assignee-error-lt"), null);
		assert.equal(cell("f1").textContent, "alpha");
		assert.equal(cell("f1").disabled, false);
	});
	it("after a successful change the reloaded list shows the new assignee on the feature and on its child tasks", async () => {
		const c = withOwner({ items: TREE });
		c.assign = async (id, wolf) => {
			c.items = [item(id, "feature", { assignee: wolf, title: "F1" }), item("t1", "task", { partOf: id, assignee: wolf }), TREE[2]!];
			return { ok: true, data: {} };
		};
		await openTree(c);
		await assignTo("f1", "luka");
		await settle();
		assert.equal(cell("f1").textContent, "luka");
		assert.equal(cell("t1").textContent, "luka");
	});
	it("disables only the row being changed, and one row finishing neither re-enables the other nor clears its error", async () => {
		const a = deferred<{ ok: false; reason: "error"; message: string }>();
		const b = deferred<{ ok: true; data: object }>();
		const c = withOwner({ items: TREE, assign: (id) => (id === "f1" ? a.promise : b.promise) });
		await openTree(c);
		await assignTo("f1", "luka");
		await assignTo("lt", "alpha");
		assert.deepEqual([cell("f1").disabled, cell("lt").disabled], [true, true]);
		await act(async () => a.resolve({ ok: false, reason: "error", message: "f1 refused" }));
		assert.deepEqual([cell("f1").disabled, cell("lt").disabled], [false, true]);
		assert.equal(q("work-assignee-error-f1")!.textContent, "f1 refused");
		await act(async () => b.resolve({ ok: true, data: {} }));
		await settle();
		assert.equal(cell("lt").disabled, false);
		assert.equal(q("work-assignee-error-f1")!.textContent, "f1 refused", "row B's success leaves row A's error");
	});
	it("a row's error clears on its next successful change", async () => {
		let fail = true;
		const c = withOwner({ items: TREE, assign: async () => (fail ? { ok: false, reason: "error", message: "nope" } : { ok: true, data: {} }) });
		await openTree(c);
		await assignTo("f1", "luka");
		await settle();
		assert.equal(q("work-assignee-error-f1")!.textContent, "nope");
		fail = false;
		await assignTo("f1", "luka");
		await settle();
		assert.equal(q("work-assignee-error-f1"), null);
	});
	it("a thrown assign shows an error and re-enables the cell", async () => {
		await openTree(withOwner({ items: TREE, assign: async () => { throw new Error("boom"); } }));
		await assignTo("f1", "luka");
		await settle();
		assert.equal(q("work-assignee-error-f1")!.textContent, "boom");
		assert.equal(cell("f1").disabled, false);
	});
	it("says so when the change worked but the list could not be read again", async () => {
		const c = withOwner({ items: TREE });
		c.assign = async () => {
			c.list = async () => ({ ok: false, reason: "error", message: "down" });
			return { ok: true, data: {} };
		};
		await openTree(c);
		await assignTo("f1", "luka");
		await settle();
		assert.equal(q("work-assignee-error-f1")!.textContent, "assigned, but the list couldn't refresh");
	});
	const evt = (el: Element, type: string, props: object = {}) => act(async () => { el.dispatchEvent(Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), props)); });
	it("the menu has menu/menuitem roles, arrow keys walk the options, and a pick hands focus back to the button", async () => {
		await openTree(withOwner({ items: TREE, assignees: async () => ({ ok: true, data: ["alpha", "luka", "zed"] }) }));
		assert.equal(cell("f1").getAttribute("aria-haspopup"), "menu");
		await click(cell("f1"));
		assert.equal(qa('[role="menu"]').length, 1);
		assert.deepEqual(qa('[role="menuitem"]').map((o) => o.getAttribute("data-testid")), ["work-assignee-option-f1-luka", "work-assignee-option-f1-zed"]);
		const first = q("work-assignee-option-f1-luka")!;
		first.focus();
		await evt(first, "keydown", { key: "ArrowDown" });
		assert.equal(focusedId(), q("work-assignee-option-f1-zed")!.getAttribute("data-testid"));
		await click(q("work-assignee-option-f1-zed")!);
		assert.equal(focusedId(), cell("f1")!.getAttribute("data-testid"));
	});
	it("Escape and an outside click close the menu and focus the button; a press on the menu's own body (not an option) keeps it open", async () => {
		await openTree(withOwner({ items: TREE }));
		await click(cell("f1"));
		await evt(q("work-assignee-menu-f1")!, "pointerdown");
		assert.ok(q("work-assignee-menu-f1"), "the menu body's padding is inside");
		await evt(document.body, "pointerdown");
		assert.equal(q("work-assignee-menu-f1"), null);
		assert.equal(focusedId(), cell("f1")!.getAttribute("data-testid"));
		focusedEl = null;
		await click(cell("f1"));
		await evt(document as unknown as Element, "keydown", { key: "Escape" });
		assert.equal(q("work-assignee-menu-f1"), null);
		assert.equal(focusedId(), cell("f1")!.getAttribute("data-testid"));
	});
	it("shows \"can't load wolves\" inside the menu when the wolves cannot be loaded", async () => {
		await openTree(withOwner({ items: TREE, assignees: async () => ({ ok: false, reason: "error", message: "HTTP 502" }) }));
		await click(cell("f1"));
		assert.match(q("work-assignee-menu-f1")!.textContent ?? "", /can't load wolves: HTTP 502/);
		assert.deepEqual(optionKeys("f1"), []);
	});
});

describe("moving items", () => {
	const MV = [
		item("i1", "initiative", { title: "Phase 1" }),
		item("f1", "feature", { partOf: "i1", assignee: "alpha", title: "F1" }),
		item("f2", "feature", { partOf: "i1", assignee: "luka", title: "F2" }),
		item("t1", "task", { partOf: "f1" }),
		item("lt", "task", { title: "LT" }),
		item("inbox", "feature", { container: true, title: "Inbox" }),
	];
	type Moves = [string, string | null][];
	const withMove = (move: NonNullable<WorkClient["move"]>, over: Partial<Fake> = {}) => fake({ items: MV, move, ...over });
	const openAll = async (c: Fake) => {
		await open(c);
		await click(q("work-toggle-i1")!);
		await click(q("work-toggle-f1")!);
		await click(q("work-toggle-no-initiative")!);
	};
	const drag = async (id: string, target: string) => {
		await fire(q(`work-row-${id}`)!, "onDragStart");
		await fire(q(`work-row-${target}`)!, "onDrop");
		await settle();
	};
	const draggable = (id: string) => q(`work-row-${id}`)!.getAttribute("draggable");
	it("moving is drag-only: no Move to menu; tasks and features drag, initiatives and the Inbox container do not", async () => {
		await openAll(withMove(async () => ({ ok: true, data: {} })));
		assert.equal(q("work-move-t1"), null);
		assert.equal(q("work-move-menu-t1"), null);
		assert.equal(qa("select").filter((e) => e.getAttribute("data-testid") !== "work-domain").length, 0);
		assert.equal(draggable("t1"), "true");
		assert.equal(draggable("f1"), "true");
		assert.equal(draggable("i1"), null);
	});
	it("dragging shows only valid targets, and dropping on one calls move; a drop elsewhere does nothing", async () => {
		const moves: Moves = [];
		await openAll(withMove(async (id, to) => (moves.push([id, to]), { ok: true, data: {} })));
		await fire(q("work-row-t1")!, "onDragStart");
		const marked = qa("[data-drop-target]").map((r) => r.getAttribute("data-testid"));
		assert.deepEqual(marked, ["work-row-f2", "work-row-no-initiative"]);
		const props = (el: HTMLElement) => (el as unknown as Record<string, Record<string, unknown>>)[Object.keys(el).find((k) => k.startsWith("__reactProps"))!]!;
		assert.equal(props(q("work-row-lt")!).onDrop, undefined, "a non-target row ignores drops");
		assert.equal(props(q("work-row-f1")!).onDrop, undefined, "so does the item's own parent");
		assert.deepEqual(moves, []);
		await fire(q("work-row-f2")!, "onDrop");
		await settle();
		assert.deepEqual(moves, [["t1", "f2"]]);
		assert.equal(qa("[data-drop-target]").length, 0, "highlight ends with the drop");
	});
	it("says the task was handed to the other wolf only when the hub reports it, and keeps it after the reload", async () => {
		let reassigned = true;
		await openAll(withMove(async (id) => ({ ok: true, data: reassigned ? { reassigned: [{ id, from: "alpha", to: "luka" }] } : {} })));
		await drag("t1", "f2");
		assert.equal(q("work-move-msg-t1")!.textContent, "Moved under F2; now assigned to luka");
		reassigned = false;
		await drag("t1", "f2");
		assert.equal(q("work-move-msg-t1"), null);
	});
	it("a cancelled drag (dragend, no drop) clears the highlights, even when the row is gone", async () => {
		await openAll(withMove(async () => ({ ok: true, data: {} })));
		await fire(q("work-row-t1")!, "onDragStart");
		assert.equal(qa("[data-drop-target]").length, 2);
		await act(async () => { window.dispatchEvent(new dom.window.Event("dragend")); });
		assert.equal(qa("[data-drop-target]").length, 0);
	});
	it("drops the handoff note once the list has been read again after the move's own reload", async () => {
		await openAll(withMove(async (id) => ({ ok: true, data: { reassigned: [{ id, from: "alpha", to: "luka" }] } })));
		await drag("t1", "f2");
		assert.equal(q("work-move-msg-t1")?.getAttribute("data-kind"), "handoff");
		await act(async () => { window.dispatchEvent(new dom.window.Event("focus")); });
		await settle();
		assert.equal(q("work-move-msg-t1"), null);
	});
	it("a refused move shows the hub message on that row and leaves the list as it was", async () => {
		const c = withMove(async () => ({ ok: false, reason: "error", message: "wolf luka is not here" }));
		await openAll(c);
		const before = rows();
		await drag("t1", "f2");
		assert.equal(q("work-move-msg-t1")!.textContent, "wolf luka is not here");
		assert.equal(q("work-move-msg-t1")!.getAttribute("data-kind"), "error");
		assert.deepEqual(rows(), before);
		assert.equal(draggable("t1"), "true");
	});
	it("disables only the moving row while its move runs, then re-enables it", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		await openAll(withMove(async () => (await gate, { ok: true, data: {} })));
		await fire(q("work-row-t1")!, "onDragStart");
		await fire(q("work-row-f2")!, "onDrop");
		assert.equal(draggable("t1"), null);
		assert.equal(draggable("lt"), "true");
		release();
		await settle();
		assert.equal(draggable("t1"), "true");
	});
});

describe("undoing a move", () => {
	const UI = [
		item("i1", "initiative", { title: "Phase 1" }),
		item("f1", "feature", { partOf: "i1", assignee: "alpha", title: "F1" }),
		item("f2", "feature", { partOf: "i1", assignee: "luka", title: "F2" }),
		item("t1", "task", { partOf: "f1", title: "T1" }),
		item("lt", "task", { title: "LT" }),
		item("lf", "feature", { title: "LF" }),
		item("it", "task", { partOf: "inbox", title: "IT" }),
		item("inbox", "feature", { container: true, title: "Inbox" }),
	];
	type Call = [string, string | null];
	interface Rec { moves: Call[]; assigns: Call[] }
	const setup = async (opts: { move?: (id: string, to: string | null, n: number) => ReturnType<NonNullable<WorkClient["move"]>>; assign?: NonNullable<WorkClient["assign"]>; items?: WorkListItem[]; undoMs?: number } = {}): Promise<Rec & { c: Fake }> => {
		if (root) { act(() => root!.unmount()); root = null; document.body.innerHTML = ""; }
		const rec: Rec = { moves: [], assigns: [] };
		const c = fake({
			items: opts.items ?? UI,
			move: async (id, to) => (rec.moves.push([id, to]), opts.move ? opts.move(id, to, rec.moves.length) : { ok: true, data: {} }),
			assign: async (id, w) => (rec.assigns.push([id, w]), opts.assign ? opts.assign(id, w) : { ok: true, data: {} }),
		});
		await mount(c, "/work", opts.undoMs === undefined ? {} : { undoMs: opts.undoMs });
		await settle();
		for (const k of ["i1", "f1", "no-initiative"]) await click(q(`work-toggle-${k}`)!);
		return Object.assign(rec, { c });
	};
	/** Where each draggable row is dropped: the first valid target. */
	const DROP: Record<string, string> = { t1: "f2", lf: "i1", it: "f1", lt: "f1" };
	const pick = async (key: string) => {
		await fire(q(`work-row-${key}`)!, "onDragStart");
		await fire(q(`work-row-${DROP[key]!}`)!, "onDrop");
		await settle();
	};
	const text = () => q("work-move-toast-msg")?.textContent;
	const handoff = (id: string, from: string | null) => async () => ({ ok: true as const, data: { reassigned: [{ id, from, to: "luka" }] } });

	it("announces a move with an Undo, adding the new assignee after a handoff", async () => {
		await setup();
		await pick("t1");
		assert.equal(text(), "Moved T1 to F2");
		assert.ok(q("work-move-undo"));
		await setup({ move: handoff("t1", "alpha") });
		await pick("t1");
		assert.equal(text(), "Moved T1 to F2 and assigned to luka");
	});
	it("undo moves back to the old parent: a feature to no initiative (null), a task to its Inbox container", async () => {
		const r = await setup();
		await pick("lf");
		await click(q("work-move-undo")!);
		await settle();
		assert.deepEqual(r.moves, [["lf", "i1"], ["lf", null]]);
		assert.equal(text(), "Move undone");
		assert.equal(q("work-move-undo"), null, "no redo chain");
		await pick("it");
		await click(q("work-move-undo")!);
		await settle();
		assert.deepEqual(r.moves.slice(2), [["it", "f1"], ["it", "inbox"]]);
	});
	it("undo after a handoff gives the old assignee back, unless the move-back already did", async () => {
		const r = await setup({ move: (id, _to, n) => handoff(id, "alpha")().then((x) => (n === 2 ? { ok: true as const, data: { reassigned: [{ id, from: "luka", to: "alpha" }] } } : x)) });
		await pick("t1");
		await click(q("work-move-undo")!);
		await settle();
		assert.deepEqual(r.moves, [["t1", "f2"], ["t1", "f1"]]);
		assert.deepEqual(r.assigns, [], "the move-back handed it to alpha already");
		const r2 = await setup({ move: (id, _to, n) => (n === 2 ? Promise.resolve({ ok: true as const, data: {} }) : handoff(id, "alpha")()) });
		await pick("t1");
		await click(q("work-move-undo")!);
		await settle();
		assert.deepEqual(r2.assigns, [["t1", "alpha"]]);
	});
	it("a failed undo shows the hub's message, keeps the notification and leaves the list alone", async () => {
		const r = await setup({ move: (_id, _to, n) => Promise.resolve(n === 1 ? { ok: true as const, data: {} } : { ok: false as const, reason: "error" as const, message: "hub says no" }) });
		await pick("t1");
		const before = rows();
		await click(q("work-move-undo")!);
		await settle();
		assert.equal(text(), "hub says no");
		assert.ok(q("work-move-undo"));
		assert.deepEqual(rows(), before);
		assert.equal(r.assigns.length, 0);
	});
	it("says so when the move-back worked but the assignee could not be restored", async () => {
		await setup({ move: (id, _to, n) => (n === 2 ? Promise.resolve({ ok: true as const, data: {} }) : handoff(id, "alpha")()), assign: async () => ({ ok: false, reason: "error", message: "alpha is offline" }) });
		await pick("t1");
		await click(q("work-move-undo")!);
		await settle();
		assert.equal(text(), "moved back, but couldn't restore the assignee: alpha is offline");
	});
	it("the notification goes after its timeout, and a second move replaces it", async () => {
		await setup({ undoMs: 60 });
		await pick("t1");
		await pick("lf");
		assert.equal(qa('[data-testid="work-move-toast"]').length, 1);
		assert.equal(text(), "Moved LF to Phase 1");
		await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
		assert.equal(q("work-move-toast"), null);
	});
	it("a double click on Undo sends one undo, not two", async () => {
		const r = await setup({ move: (id, _to, n) => (n === 2 ? Promise.resolve({ ok: true as const, data: {} }) : handoff(id, "alpha")()) });
		await pick("t1");
		const btn = q("work-move-undo")!;
		await act(async () => {
			btn.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
			btn.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
		});
		await settle();
		assert.equal(r.moves.length, 2);
		assert.deepEqual(r.assigns, [["t1", "alpha"]]);
	});
	it("a failed undo's notification times out too, Undo with it", async () => {
		await setup({ undoMs: 60, move: (_id, _to, n) => Promise.resolve(n === 1 ? { ok: true as const, data: {} } : { ok: false as const, reason: "error" as const, message: "hub says no" }) });
		await pick("t1");
		await click(q("work-move-undo")!);
		await settle();
		assert.equal(text(), "hub says no");
		await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
		assert.equal(q("work-move-toast"), null);
		assert.equal(q("work-move-undo"), null);
	});
	it("an undo finishing after a newer move leaves the newer notification and its Undo alone", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		await setup({ move: async (_id, _to, n) => (n === 2 ? (await gate, { ok: true as const, data: {} }) : { ok: true as const, data: {} }) });
		await pick("t1");
		await click(q("work-move-undo")!);
		await pick("lf");
		assert.equal(text(), "Moved LF to Phase 1");
		release();
		await settle();
		assert.equal(text(), "Moved LF to Phase 1");
		assert.ok(q("work-move-undo"));
	});
	it("offers no Undo when the previous parent is unknown or its Inbox container is gone", async () => {
		await setup();
		await pick("lt");
		assert.equal(text(), "Moved LT to F1");
		assert.equal(q("work-move-undo"), null);
		await setup({ items: UI.filter((x) => x.id !== "inbox") });
		await pick("it");
		assert.ok(q("work-move-toast"));
		assert.equal(q("work-move-undo"), null);
	});
});
