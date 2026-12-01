/** The shared Loading, Empty and Error states: the roles screen readers rely on, the default copy, and the retry button. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { Empty, ErrorState, Loading } from "../../../components/states/states.tsx";

describe("state components", () => {
	it("Loading is a polite status with the default text, and takes its own text", () => {
		const html = renderToStaticMarkup(<Loading />);
		assert.match(html, /role="status"/);
		assert.match(html, /aria-live="polite"/);
		assert.match(html, />Loading…</);
		assert.match(renderToStaticMarkup(<Loading size="sm">Loading release notes…</Loading>), />Loading release notes…</);
	});

	it("Empty shows its message with no live role", () => {
		const html = renderToStaticMarkup(<Empty>No sessions yet.</Empty>);
		assert.match(html, />No sessions yet\.</);
		assert.doesNotMatch(html, /role=/);
	});

	it("ErrorState is an alert, shows a Retry button only when given a handler, and calls it on click", async () => {
		assert.match(renderToStaticMarkup(<ErrorState>Boom</ErrorState>), /role="alert"[^>]*>Boom</);
		assert.doesNotMatch(renderToStaticMarkup(<ErrorState>Boom</ErrorState>), /<button/);

		const dom = parseHTML("<html><body><div id='r'></div></body></html>");
		Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
		let calls = 0;
		const root = createRoot(dom.document.getElementById("r")!);
		await act(async () => root.render(<ErrorState onRetry={() => { calls += 1; }}>Boom</ErrorState>));
		const btn = dom.document.querySelector("button")!;
		assert.equal(btn.textContent, "Retry");
		await act(async () => btn.dispatchEvent(new dom.window.Event("click", { bubbles: true })));
		assert.equal(calls, 1);
	});
});
