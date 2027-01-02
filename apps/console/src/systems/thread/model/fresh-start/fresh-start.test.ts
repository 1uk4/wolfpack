import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freshStartState } from "./fresh-start.ts";
import { THREAD_COMPACTION_PART, type ViewMessage } from "../view-types.ts";

let n = 0;
const msg = (role: "user" | "assistant", text: string): ViewMessage => ({
  id: `m${++n}`,
  role,
  parts: [{ type: "text", text }],
});
const ask = (press: string) => msg("user", `The owner pressed "Fresh start".\n\n[fresh-start id=${press}]`);
const reply = (press: string, body: string) => msg("assistant", `=== PAGE ${press} ===\n${body}\n=== END PAGE ${press} ===`);
const divider: ViewMessage = {
  id: "d",
  role: "assistant",
  parts: [{ type: THREAD_COMPACTION_PART, data: { reason: "fresh-start" } }],
};

describe("the fresh start page in a transcript", () => {
  it("takes what stands between the two lines of the last request", () => {
    const got = freshStartState([ask("a"), reply("a", "old"), ask("b"), reply("b", "- rule one\n- rule two")], false);
    assert.deepEqual(got, {
      state: "ready",
      pressId: "b",
      page: "- rule one\n- rule two",
      movedOn: false,
      notes: false,
    });
  });

  it("is writing while busy and broken once idle when the end line is cut or only an older press's page is there", () => {
    const cut = [ask("a"), msg("assistant", "=== PAGE a ===\nhalf\n=== END PAGE a ==")];
    assert.equal(freshStartState(cut, true)?.state, "writing");
    assert.equal(freshStartState(cut, false)?.state, "broken");
    assert.equal(freshStartState([ask("b"), reply("a", "old")], false)?.state, "broken");
    assert.equal(freshStartState([...cut, msg("user", "never mind")], false), null);
  });

  it("reads a page written after a tool call, and says the chat moved on after a steered or later message", () => {
    const tool: ViewMessage = {
      id: "t",
      role: "assistant",
      parts: [{ type: "text", text: "Writing the notes." }, { type: "tool-write" }],
    };
    const plain = freshStartState([ask("a"), tool, reply("a", "page")], false);
    assert.deepEqual(plain, {
      state: "ready",
      pressId: "a",
      page: "page",
      movedOn: false,
      notes: false,
    });
    for (const chat of [
      [ask("a"), msg("user", "also this"), reply("a", "page")],
      [ask("a"), reply("a", "page"), msg("assistant", "A helper finished.")],
    ]) {
      const got = freshStartState(chat, false);
      assert.equal(got?.state === "ready" && got.movedOn, true);
    }
  });

  it("knows whether the wolf wrote this press's notes file", () => {
    const wrote = (press: string, state: string): ViewMessage => ({
      id: "w",
      role: "assistant",
      parts: [{ type: "tool-write", state, input: { path: `/den/notes/howler/home.${press}.new.md` } }],
    });
    const notes = (w: ViewMessage) => {
      const got = freshStartState([ask("a"), w, reply("a", "page")], false);
      return got?.state === "ready" && got.notes;
    };
    assert.equal(notes(wrote("a", "output-available")), true);
    assert.equal(notes(wrote("a", "output-error")), false);
    assert.equal(notes(wrote("b", "output-available")), false);
  });

  it("takes the newest page when the wolf writes it again, also while a third is unfinished", () => {
    const again = [ask("a"), reply("a", "old"), msg("user", "add the ferry"), reply("a", "new")];
    const got = freshStartState(again, false);
    assert.ok(got?.state === "ready");
    assert.deepEqual([got.page, got.movedOn], ["new", false]);
    const more = freshStartState([...again, msg("user", "and the harbour"), msg("assistant", "=== PAGE a ===\nhalf")], true);
    assert.ok(more?.state === "ready");
    assert.deepEqual([more.page, more.movedOn], ["new", true]);
  });

  it("is over once the fresh start divider follows the request", () => {
    assert.equal(freshStartState([ask("a"), reply("a", "page"), divider], false), null);
  });
});
