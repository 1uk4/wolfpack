/** Seam: src/systems/thread/views (Composer, Transcript): image attachments in a DOM against a fake session and a fake upload. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: FakeResizeObserver, getComputedStyle: () => ({ getPropertyValue: () => "" }) });
(dom.document as unknown as Record<string, unknown>).oninput = null;
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: false });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];
// The blob URL calls are the browser boundary: a recorder stands in.
const made: string[] = [];
const revoked: string[] = [];
Object.assign(URL, { createObjectURL: () => { const u = `blob:t${made.length}`; made.push(u); return u; }, revokeObjectURL: (u: string) => void revoked.push(u) });

const { createRoot } = await import("react-dom/client");
const { Composer } = await import("../../../src/systems/thread/views/Composer.tsx");
const { Transcript } = await import("../../../src/systems/thread/views/Transcript.tsx");
const { createDrafts } = await import("../../../src/systems/thread/model/drafts.ts");

const tick = () => new Promise((r) => setTimeout(r, 15));
let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	document.body.innerHTML = "";
	made.length = 0;
	revoked.length = 0;
});

const png = (name: string, size = 10) => ({ name, type: "image/png", size }) as File;
type Att = { id: string; name: string; mimeType: string; size: number };

function setup(status: "ready" | "streaming" = "ready") {
	const calls = { send: [] as Array<{ text: string; attachments?: Att[] }>, steer: [] as Array<{ text: string; attachments?: Att[] | undefined }> };
	const session = {
		send: async (i: { text: string; attachments?: Att[] }) => { calls.send.push(i); },
		steer: async (text: string, attachments?: Att[]) => { calls.steer.push({ text, attachments }); },
		abort: async () => {},
	};
	const store = { value: null as unknown, read: async () => store.value, write: async (v: unknown) => { store.value = v; } };
	const drafts = createDrafts(store, { debounceMs: 5 });
	const restoreRef = { current: null as ((t: string, a?: readonly Att[]) => void) | null };
	const filesRef = { current: null as ((f: File[]) => void) | null };
	const upload = async (f: File): Promise<Att> => ({ id: `id-${f.name}`, name: f.name, mimeType: f.type, size: f.size });
	const counts: number[] = [];
	const host = document.createElement("div");
	document.body.appendChild(host);
	const mount = async () => {
		root ??= createRoot(host);
		await act(async () => { root!.render(<Composer session={session} upload={upload} filesRef={filesRef} status={status} draftKey="howler/f1" drafts={drafts} restoreRef={restoreRef} onAttachmentCount={(n) => counts.push(n)} />); await tick(); });
	};
	const attach = async (...files: File[]) => { await act(async () => { filesRef.current!(files); await tick(); }); };
	const press = async () => { await act(async () => { (host.querySelector("[data-testid='composer-main']") as HTMLButtonElement).click(); await tick(); }); };
	const chips = () => Array.from(host.querySelectorAll("[data-testid='attachment-chip']")) as HTMLElement[];
	return { calls, host, mount, attach, press, chips, restoreRef, counts };
}

describe("Composer attachments", () => {
	it("publishes the pending count, error chips excluded, and 0 once they are gone", async () => {
		const t = setup();
		await t.mount();
		await t.attach(png("a.png"), png("e.png", 0));
		assert.equal(t.counts.at(-1), 1);
		await act(async () => { (t.host.querySelector("[aria-label='Remove a.png']") as HTMLButtonElement).click(); await tick(); });
		assert.equal(t.counts.at(-1), 0);
	});

	it("a send carries only the ready attachments, with no text needed", async () => {
		const t = setup();
		await t.mount();
		await t.attach(png("a.png"), png("e.png", 0));
		assert.deepEqual(t.chips().map((c) => c.dataset.status), ["ready", "error"]);
		// The error chip holds the send until it is removed.
		await t.press();
		assert.equal(t.calls.send.length, 0);
		await act(async () => { (t.host.querySelector("[aria-label='Remove e.png']") as HTMLButtonElement).click(); await tick(); });
		await t.press();
		assert.deepEqual(t.calls.send.map((s) => [s.text, s.attachments?.map((a) => a.id)]), [["", ["id-a.png"]]]);
		assert.equal(t.chips().length, 0);
	});

	it("a steer carries the ready attachments too", async () => {
		const t = setup("streaming");
		await t.mount();
		await t.attach(png("a.png"));
		await t.press();
		assert.deepEqual(t.calls.steer.map((s) => s.attachments?.map((a) => a.id)), [["id-a.png"]]);
	});

	it("a refused send brings its attachments back as chips", async () => {
		const t = setup();
		await t.mount();
		await act(async () => { t.restoreRef.current!("again", [{ id: "x", name: "x.png", mimeType: "image/png", size: 3 }]); await tick(); });
		assert.deepEqual(t.chips().map((c) => [c.dataset.status, c.textContent]), [["ready", "x.png"]]);
	});

	it("the blob URL of a chip is revoked when the chip is removed and when the composer unmounts", async () => {
		const t = setup();
		await t.mount();
		await t.attach(png("a.png"), png("b.png"));
		assert.equal(made.length, 2);
		await act(async () => { (t.host.querySelector("[aria-label='Remove a.png']") as HTMLButtonElement).click(); await tick(); });
		assert.deepEqual(revoked, [made[0]]);
		await act(async () => { root!.unmount(); await tick(); });
		root = null;
		assert.deepEqual(revoked.sort(), [...made].sort());
	});
});

describe("Transcript attachments", () => {
	it("draws a thumbnail for a user message whose image this page uploaded, a file chip otherwise", async () => {
		const t = setup();
		await t.mount();
		await t.attach(png("a.png"));
		const messages = [{ id: "m1", role: "user" as const, parts: [{ type: "data-attachments", id: "m1-a", data: [{ id: "id-a.png", name: "a.png", mimeType: "image/png", size: 10 }, { id: "old", name: "old.png", mimeType: "image/png", size: 10 }] }] }];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const r = createRoot(host);
		await act(async () => { r.render(<Transcript messages={messages} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} />); await tick(); });
		const shown = Array.from(host.querySelectorAll("[data-testid='message-attachment']")) as HTMLElement[];
		assert.deepEqual(shown.map((s) => [s.dataset.kind, s.tagName === "IMG" ? s.getAttribute("alt") : s.textContent]), [["thumb", "a.png"], ["chip", "old.png"]]);
		await act(async () => { r.unmount(); await tick(); });
	});
});

describe("SentAttachments lazy bytes", () => {
	const att = (id: string, mimeType = "image/png") => ({ id, name: `${id}.png`, mimeType, size: 10 });
	async function render(items: Att[], read: (id: string) => Promise<Blob>) {
		const { SentAttachments } = await import("../../../src/systems/thread/views/AttachmentChips.tsx");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const r = createRoot(host);
		const draw = () => r.render(<SentAttachments items={items} read={read} />);
		await act(async () => { draw(); await tick(); });
		return { host, r, redraw: async () => { await act(async () => { draw(); await tick(); }); } };
	}
	const kinds = (host: HTMLElement) => (Array.from(host.querySelectorAll("[data-testid='message-attachment']")) as HTMLElement[]).map((s) => s.dataset.kind);

	it("shows the chip, then a thumbnail once the bytes are read, and revokes the URL on unmount", async () => {
		let release!: (b: Blob) => void;
		const pending = new Promise<Blob>((res) => { release = res; });
		const t = await render([att("lazy-1")], () => pending);
		assert.deepEqual(kinds(t.host), ["chip"]);
		await act(async () => { release(new Blob(["x"], { type: "image/png" })); await tick(); });
		assert.deepEqual(kinds(t.host), ["thumb"]);
		await act(async () => { t.r.unmount(); await tick(); });
		assert.equal(made.length, 1);
		assert.deepEqual(revoked, made);
	});

	it("never reads a non-image, and reads each id once across re-renders", async () => {
		const reads: string[] = [];
		const read = async (id: string) => { reads.push(id); return new Blob(["x"], { type: "image/png" }); };
		const t = await render([att("lazy-2"), att("doc-1", "application/pdf")], read);
		await t.redraw();
		await t.redraw();
		assert.deepEqual(reads, ["lazy-2"]);
		assert.deepEqual(kinds(t.host), ["thumb", "chip"]);
		await act(async () => { t.r.unmount(); await tick(); });
	});
});
