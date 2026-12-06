/** Seam: the chat bar's thread rows section (src/shared/chat-bar/context-tree ContextTree) over AttachedThreadState: a wolf chooser on top, the chosen wolf's rows below in the sidebar's look, picking a row attaches. */
import { dom, setWide } from "../helpers/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const mem = new Map<string, string>();
const localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
const loc = { hash: "" };
const hist = { state: null as unknown, pushState() {}, replaceState() {} };
Object.assign(dom.window, { localStorage, location: loc, history: hist });

Object.assign(globalThis, { requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0), cancelAnimationFrame: (h: number) => clearTimeout(h) });

const { PaneProvider } = await import("../../src/shared/panes/pane-context.tsx");
const { SystemsProvider } = await import("../../src/shared/shell/systems-context.tsx");
const { AttachedThreadState, useAttachedThread } = await import("../../src/shared/chat-bar/attached-thread.tsx");
const { ContextTree } = await import("../../src/shared/chat-bar/context-tree.tsx");
type Systems = Parameters<typeof PaneProvider>[0]["systems"];
type Threads = Parameters<typeof AttachedThreadState>[0]["threads"];

const View = () => null;
const systems = [{ id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: View }] }] as unknown as Systems;
const wolves = [
	{ name: "howler", status: "online", color: "red" },
	{ name: "scout", status: "offline", color: "blue" },
];
const t = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, title, kind: "feature", status: "idle", ...extra });
const threads = {
	howler: [
		t("howler/f1", "Feature one"),
		t("howler/sub1", "Digging", { kind: "subagent", parentThreadId: "howler/f1", agent: "scout", state: "running" }),
		t("howler/home", "howler", { kind: "home" }),
	],
	scout: [t("scout/home", "scout", { kind: "home" }), t("scout/g1", "Scout feature")],
} as unknown as Threads;

let api!: NonNullable<ReturnType<typeof useAttachedThread>>;
const Probe = () => ((api = useAttachedThread()!), null);
let root: Root | null = null;
let host: HTMLElement;
let closed = 0;
beforeEach(() => setWide(true));
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	host?.remove();
});
const q = (sel: string) => Array.from(host.querySelectorAll<HTMLElement>(sel));
const rowTitles = () => q('[data-testid="den-thread"], [data-testid="den-subagent"]').map((e) => e.getAttribute("data-thread"));

async function mount() {
	closed = 0;
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () =>
		root!.render(
			<SystemsProvider systems={systems} hidden={[]}>
				<PaneProvider systems={systems}>
					<AttachedThreadState wolves={wolves} threads={threads} loaded reload={() => {}} storage={localStorage}>
						<Probe />
						<ContextTree wolf="howler" items={[]} onClose={() => void closed++} onLeave={() => {}} />
					</AttachedThreadState>
				</PaneProvider>
			</SystemsProvider>,
		),
	);
}

describe("the chat bar's wolf chooser and thread rows", () => {
	it("lists every wolf with its name and presence, the current wolf selected", async () => {
		await mount();
		const wolfRows = q('[data-testid="wolf-choice"]');
		assert.deepEqual(wolfRows.map((e) => e.getAttribute("data-wolf")), ["howler", "scout"]);
		assert.deepEqual(wolfRows.map((e) => e.getAttribute("data-online")), ["true", "false"]);
		assert.equal(wolfRows[0]!.getAttribute("aria-pressed"), "true");
		assert.match(wolfRows[1]!.textContent ?? "", /scout.*offline/);
	});

	it("shows the wolves as compact badges: mark, name and a presence dot, no role line", async () => {
		await mount();
		const chooser = q('[data-testid="wolf-chooser"]')[0]!;
		assert.doesNotMatch(chooser.textContent ?? "", /orchestrator/);
		assert.equal(chooser.querySelectorAll('[data-testid="session-meta"]').length, 0);
		assert.equal(chooser.querySelectorAll('[data-testid="wolf-choice-dot"]').length, 2);
	});

	it("orders the rows home, then features, then subagents (nested)", async () => {
		await mount();
		assert.deepEqual(rowTitles(), ["howler/home", "howler/f1", "howler/sub1"]);
		assert.match(q('[data-testid="den-subagent"]')[0]!.textContent ?? "", /Digging · scout/);
	});

	it("picking another wolf swaps the rows to that wolf's threads", async () => {
		await mount();
		await act(async () => q('[data-testid="wolf-choice"][data-wolf="scout"]')[0]!.click());
		assert.deepEqual(rowTitles(), ["scout/home", "scout/g1"]);
	});

	it("picking a row attaches the chat to it and closes; eye and chat actions stay on the row", async () => {
		await mount();
		assert.equal(q('[data-testid="den-thread-viz"]').length, 3 - 1);
		assert.equal(q('[data-testid="den-thread-open"]').length, 2);
		await act(async () => q('[data-testid="den-thread"][data-thread="howler/f1"]')[0]!.click());
		assert.equal(api.attached?.threadId, "howler/f1");
		assert.equal(closed, 1);
	});
});
