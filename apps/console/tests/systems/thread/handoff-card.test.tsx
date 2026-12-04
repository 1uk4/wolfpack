/** Seam: src/systems/thread/views (ToolRow): a settled thread_open hand-off draws as a card, not a tool row (TH-07.5, TH-09). */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolRow } from "../../../src/systems/thread/views/ToolRow.tsx";

const draw = (result: string): string => renderToStaticMarkup(<ToolRow entry={{ callId: "c1", name: "thread_open", summary: "x", status: "done", result }} />);

describe("hand-off card", () => {
	it("replaces the tool row with a card that opens the new thread, warning when the brief was not delivered", () => {
		const html = draw("Handed off work-wolfpack-AbCdEfG1: thread howler/f9, branch feat/x, created, pointer not accepted");
		assert.equal(html.includes("data-testid=\"tool-row\""), false);
		assert.match(html, /data-testid="handoff-card"/);
		assert.match(html, /Handed off/);
		assert.match(html, /href="#\/threads\?id=howler%2Ff9"/);
		assert.match(html, /Brief not delivered/);
	});

	it("keeps the plain tool row for a refused hand-off", () => {
		const html = draw("Not handed off: no such item");
		assert.match(html, /data-testid="tool-row"/);
		assert.equal(html.includes("handoff-card"), false);
	});
});
