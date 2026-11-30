/**
 * Handoff card (home transcript) and the From home link (feature thread header).
 * Seam: parseHandoffResult (the thread_open result text), HandoffCard and FromHomeLink rendered.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHandoffResult } from "../../../src/core/thread/handoff.ts";
import { HandoffCard, FromHomeLink } from "../../../components/thread/handoff-card.tsx";
import type { ToolEntry } from "../../../src/core/index.ts";

// Exact output format of the harness thread_open tool: packages/harness/src/wolfd/thread-tools.test.ts (thread ids are `<wolf>/<slug>`).
const OK = "Handed off work-wolfpack-abc1234: thread howler/feat-1, branch feat/abc, created, pointer accepted. It works on its own; do not poll.";
const NOT_ACCEPTED = OK.replace("pointer accepted", "pointer not accepted");
const entry = (over: Partial<ToolEntry>): ToolEntry => ({ callId: "c1", name: "thread_open", summary: "", status: "done", result: OK, ...over });

describe("parseHandoffResult", () => {
	it("reads work id, thread id, branch and created/reused from a successful result", () => {
		assert.deepEqual(parseHandoffResult(entry({})), { workId: "work-wolfpack-abc1234", threadId: "howler/feat-1", branch: "feat/abc", created: true, pointerAccepted: true });
		assert.equal(parseHandoffResult(entry({ result: OK.replace("created", "reused") }))?.created, false);
	});
	it("handles a branch of (none)", () => {
		assert.deepEqual(parseHandoffResult(entry({ result: "Handed off work-wolfpack-abc1234: thread howler/feat-1, branch (none), reused, pointer accepted. It works on its own; do not poll." })), {
			workId: "work-wolfpack-abc1234",
			threadId: "howler/feat-1",
			created: false,
			pointerAccepted: true,
		});
	});
	it("reads pointer not accepted as pointerAccepted false", () => {
		assert.equal(parseHandoffResult(entry({ result: NOT_ACCEPTED }))?.pointerAccepted, false);
	});
	it("stays a normal tool row for refusals, errors, other tools and a missing result", () => {
		assert.equal(parseHandoffResult(entry({ result: "Not handed off: the user said no." })), null);
		assert.equal(parseHandoffResult(entry({ status: "error" })), null);
		assert.equal(parseHandoffResult(entry({ name: "bash" })), null);
		assert.equal(parseHandoffResult(entry({ result: undefined, status: "running" })), null);
		assert.equal(parseHandoffResult(entry({ result: "Asked the user to hand off work-a-b." })), null);
	});
});

describe("HandoffCard", () => {
	it("shows the feature, the thread, the time and an Open link to the feature thread", () => {
		const html = renderToStaticMarkup(<HandoffCard wolf="howler" handoff={parseHandoffResult(entry({}))!} at={Date.UTC(2026, 0, 1, 12, 0)} />);
		assert.match(html, /data-testid="handoff-card"/);
		assert.match(html, /abc1234/);
		assert.match(html, /thread howler\/feat-1/);
		assert.match(html, /<time/);
		assert.match(html, /href="\/wolf\/howler\/thread\/feat-1"/);
		assert.match(html, />Open</);
		assert.doesNotMatch(html, /Brief not delivered/);
		assert.match(html, /title="thread howler\/feat-1 · feat\/abc"/);
	});
	it("says the brief was not delivered when the pointer was not accepted, and keeps Open", () => {
		const html = renderToStaticMarkup(<HandoffCard wolf="howler" handoff={parseHandoffResult(entry({ result: NOT_ACCEPTED }))!} />);
		assert.match(html, /Brief not delivered/);
		assert.match(html, /href="\/wolf\/howler\/thread\/feat-1"/);
		assert.match(html, />Open</);
	});
	it("omits the time when unknown", () => {
		const html = renderToStaticMarkup(<HandoffCard wolf="howler" handoff={parseHandoffResult(entry({}))!} />);
		assert.doesNotMatch(html, /<time/);
	});
});

describe("FromHomeLink", () => {
	it("links back to the opener thread when openerThreadId is set", () => {
		const html = renderToStaticMarkup(<FromHomeLink wolf="howler" openerThreadId="howler/home" />);
		assert.match(html, /data-testid="from-home-link"/);
		assert.match(html, /href="\/wolf\/howler\/thread\/home"/);
		assert.match(html, /From home/);
	});
	it("renders nothing without an opener", () => {
		assert.equal(renderToStaticMarkup(<FromHomeLink wolf="howler" />), "");
	});
});
