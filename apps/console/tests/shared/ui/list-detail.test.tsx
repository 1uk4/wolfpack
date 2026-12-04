/** Seam: src/shared/ui/list-detail.tsx rendered to markup: which panes exist, labels, Back button. Misses the md breakpoint paint (browser check). */
import "../../helpers/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ListDetail } from "../../../src/shared/ui/list-detail.tsx";

const render = (selected: boolean, onBack = () => {}) =>
	renderToStaticMarkup(<ListDetail list={<p>the list</p>} detail={<p>the detail</p>} selected={selected} onBack={onBack} listLabel="Threads" detailLabel="Thread" />);

describe("ListDetail", () => {
	it("shows only the list below md while nothing is selected, and the list pane is its own scroller", () => {
		const html = render(false);
		assert.match(html, /<section[^>]*aria-label="Threads"[^>]*class="[^"]*overflow-y-auto[^"]*min-h-0/);
		assert.match(html, /<section[^>]*aria-label="Thread"[^>]*class="[^"]*hidden md:flex/);
		assert.doesNotMatch(html, /aria-label="Back"/);
	});
	it("shows the detail with a 44px Back button below md once something is selected", () => {
		const html = render(true);
		assert.match(html, /<section[^>]*aria-label="Threads"[^>]*class="[^"]*hidden md:block/);
		assert.match(html, /<button[^>]*aria-label="Back"[^>]*class="[^"]*min-h-11[^"]*min-w-11[^"]*md:hidden/);
	});
	it("Back calls onBack", () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		let n = 0;
		act(() => root.render(<ListDetail list={null} detail={<p>d</p>} selected onBack={() => n++} listLabel="L" detailLabel="D" />));
		act(() => void host.querySelector('[aria-label="Back"]')!.dispatchEvent(new (globalThis as any).Event("click", { bubbles: true })));
		assert.equal(n, 1);
		act(() => root.unmount());
	});
});
