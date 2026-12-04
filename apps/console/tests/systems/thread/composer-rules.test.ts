/** Seam: src/systems/thread/model/composer-rules: what Enter does, and how a refused send's text comes back. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { composerStepsAside, dropTarget, enterAction, keyAction, mergeRestore, replaceHint, sendBlocked } from "../../../src/systems/thread/model/composer-rules.ts";

describe("enterAction", () => {
	it("follows the busy / canSend table", () => {
		assert.equal(enterAction({ busy: true, canSend: true }), "send");
		assert.equal(enterAction({ busy: true, canSend: false }), "stop");
		assert.equal(enterAction({ busy: false, canSend: true }), "send");
		assert.equal(enterAction({ busy: false, canSend: false }), "none");
	});
});

describe("keyAction", () => {
	const idle = { busy: false, canSend: true, touch: false, composing: false };
	it("desktop: Enter sends, Shift+Enter is a newline, Cmd/Ctrl+Enter sends", () => {
		assert.equal(keyAction({ key: "Enter", shift: false, mod: false, ...idle }), "send");
		assert.equal(keyAction({ key: "Enter", shift: true, mod: false, ...idle }), "newline");
		assert.equal(keyAction({ key: "Enter", shift: false, mod: true, ...idle }), "send");
	});
	it("touch: Enter is a newline, Cmd/Ctrl+Enter still sends", () => {
		assert.equal(keyAction({ key: "Enter", shift: false, mod: false, ...idle, touch: true }), "newline");
		assert.equal(keyAction({ key: "Enter", shift: false, mod: true, ...idle, touch: true }), "send");
	});
	it("an IME composition and other keys are left alone; busy with text steers, busy and empty stops", () => {
		assert.equal(keyAction({ key: "Enter", shift: false, mod: false, ...idle, composing: true }), "newline");
		assert.equal(keyAction({ key: "a", shift: false, mod: false, ...idle }), "newline");
		assert.equal(keyAction({ key: "Enter", shift: false, mod: false, ...idle, busy: true }), "send");
		assert.equal(keyAction({ key: "Enter", shift: false, mod: false, ...idle, busy: true, canSend: false }), "stop");
		assert.equal(keyAction({ key: "Enter", shift: false, mod: false, ...idle, canSend: false }), "none");
	});
});

describe("mergeRestore", () => {
	it("puts the failed text back alone when nothing was typed since", () => {
		assert.equal(mergeRestore("the failed text", ""), "the failed text");
	});
	it("puts the failed text first, then what was typed since", () => {
		assert.equal(mergeRestore("the failed text", "and more"), "the failed text\nand more");
	});
});

describe("dropTarget (TH-01.29)", () => {
	it("routes a drop to the inline answer composer, else the bar, else the note, else the chat composer", () => {
		assert.equal(dropTarget({ inlineAnswer: true, bar: true, note: true }), "inline");
		assert.equal(dropTarget({ inlineAnswer: false, bar: true, note: true }), "bar");
		assert.equal(dropTarget({ inlineAnswer: false, bar: false, note: true }), "note");
		assert.equal(dropTarget({ inlineAnswer: false, bar: false, note: false }), "composer");
	});
});

describe("composerStepsAside (TH-01.37)", () => {
	it("steps aside only while another thread's bar is on screen over this page", () => {
		assert.equal(composerStepsAside({ attachedThreadId: "howler/f2", threadId: "howler/f1", barHidden: false }), true);
		assert.equal(composerStepsAside({ attachedThreadId: "howler/f1", threadId: "howler/f1", barHidden: false }), false);
		assert.equal(composerStepsAside({ attachedThreadId: null, threadId: "howler/f1", barHidden: false }), false);
		assert.equal(composerStepsAside({ attachedThreadId: "howler/f2", threadId: "howler/f1", barHidden: true }), false);
	});
});

describe("sendBlocked (TH-01.33)", () => {
	it("blocks sending while the bound feature is graduating", () => {
		assert.equal(sendBlocked({ graduating: true }), true);
		assert.equal(sendBlocked({ graduating: false }), false);
	});
});

describe("replaceHint (TH-01.37)", () => {
	it("says what a typed message does to the waiting cards", () => {
		assert.equal(replaceHint([]), null);
		assert.equal(replaceHint([{ card: { tool: "ask", paged: true } }]), "Sending a message replaces the open questions.");
		assert.equal(replaceHint([{ card: { tool: "crawl_run" } }]), "Sending a message cancels this confirmation.");
		assert.equal(replaceHint([{ card: { tool: "crawl_run" } }, { card: { tool: "ask" } }]), "Sending a message replaces the open questions.");
	});
});
