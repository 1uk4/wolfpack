/** Seam: src/systems/thread/views/ask/SettledAsk: what the transcript draws for a closed ask call (TH-01.25, TH-11.23, TH-12.8). */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { SettledAsk } = await import("../../../src/systems/thread/views/ask/SettledAsk.tsx");

const field = { id: "a", kind: "single", label: "Pick?", options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }] };

it("draws a paged ask as the Q → A record and a single-page ask as the answered card", () => {
	const paged = renderToStaticMarkup(<SettledAsk threadId="t" call={{ card: { tool: "ask", paged: true, fields: [field] } as never, answer: { a: { value: "b" } } as never, closed: "answered" }} />);
	assert.match(paged, /data-testid="ask-record"/);
	assert.match(paged, /Questions answered/);
	const single = renderToStaticMarkup(<SettledAsk threadId="t" call={{ card: { tool: "ask", title: "Pick?", fields: [field] } as never, answer: { a: { value: "b" } } as never, closed: "answered" }} />);
	assert.match(single, /data-testid="answered-card"/);
});

it("marks a replaced paged ask as replaced", () => {
	const html = renderToStaticMarkup(<SettledAsk threadId="t" call={{ card: { tool: "ask", paged: true, fields: [field] } as never, dismissed: true, closed: "superseded" }} />);
	assert.match(html, /Questions replaced by your message/);
});
