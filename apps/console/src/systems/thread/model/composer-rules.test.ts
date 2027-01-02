/** Seam: src/systems/thread/model/composer-rules: what Enter does, and how a refused send's text comes back. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dropTarget, enterAction, keyAction, mergeEdit, mergeRestore, replaceHint } from "./composer-rules.ts";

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

describe("replaceHint (TH-01.37)", () => {
  it("says what a typed message does to the waiting cards", () => {
    assert.equal(replaceHint([]), null);
    assert.equal(
      replaceHint([{ card: { tool: "ask", paged: true } }]),
      "Sending a message closes the questions. To keep your answers, tap Submit and add a note.",
    );
    assert.equal(replaceHint([{ card: { tool: "crawl_run" } }]), "Sending a message cancels this confirmation.");
    assert.equal(
      replaceHint([{ card: { tool: "crawl_run" } }, { card: { tool: "ask" } }]),
      "Sending a message closes the questions. To keep your answers, tap Submit and add a note.",
    );
  });
});

describe("replaceHint with a questionnaire that stays", () => {
  const stays = { card: { tool: "ask", paged: true, meta: { stays: true } } };
  it("says the questions stay open, unless a card that closes is open too", () => {
    assert.equal(replaceHint([stays]), "Your questions stay open when you send a message.");
    assert.equal(
      replaceHint([stays, { card: { tool: "ask", paged: true } }]),
      "Sending a message closes the questions. To keep your answers, tap Submit and add a note.",
    );
    assert.equal(replaceHint([stays, { card: { tool: "crawl_run" } }]), "Sending a message cancels this confirmation.");
  });
});

describe("mergeEdit", () => {
  it("puts the queued text back alone when the field is empty", () => {
    assert.equal(mergeEdit("queued text", ""), "queued text");
  });
  it("puts the queued text first, a blank line, then the existing draft", () => {
    assert.equal(mergeEdit("queued text", "my draft"), "queued text\n\nmy draft");
  });
});
