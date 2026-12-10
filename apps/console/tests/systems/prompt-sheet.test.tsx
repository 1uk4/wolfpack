import { mountView, tick, unmountView } from "../helpers/mount-view.tsx";
import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, describe, it } from "node:test";

const { PromptSheet, promptMeta } = await import("../../src/shared/ui/prompt-reader.tsx");
afterEach(unmountView);

const Ev = () => (globalThis.window as unknown as { Event: typeof Event }).Event;

describe("prompt modal", () => {
	it("closes on Escape and on a backdrop click, but not on a click inside the card", async () => {
		let closed = 0;
		const { host } = await mountView(<PromptSheet title="T" label="Prompt T" onClose={() => { closed++; }}><button type="button">Edit</button></PromptSheet>, { hash: "#/settings", api: {} as never });
		const dialog = host.querySelector("[role=dialog]")!;
		assert.equal(dialog.getAttribute("aria-label"), "Prompt T");
		await act(async () => { host.querySelector("h2")!.dispatchEvent(new (Ev())("click", { bubbles: true })); await tick(); });
		assert.equal(closed, 0);
		await act(async () => { (dialog.firstElementChild as Element).dispatchEvent(new (Ev())("click", { bubbles: true })); await tick(); });
		assert.equal(closed, 1);
		await act(async () => { window.dispatchEvent(Object.assign(new (Ev())("keydown", { bubbles: true }), { key: "Escape" })); await tick(); });
		assert.equal(closed, 2);
	});

	it("meta line shows no file path or id", () => {
		const m = promptMeta({ id: "pipeline.observer", label: "Observer", text: "hello", shape: "complete", source: "default", file: "packages/engine/src/config/prompts/memory.ts" } as never);
		assert.equal(m, "Complete prompt · ≈2 tokens · built in");
		assert.doesNotMatch(m, /\//);
	});
});
