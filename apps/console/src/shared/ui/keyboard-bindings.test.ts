import assert from "node:assert/strict";
import { test } from "node:test";
import { IS_MAC, KEYBOARD_ACTIONS, actionForBinding, bindingForAction, eventBinding, formatBinding, kbdEventForAction } from "./keyboard.ts";

const ev = (key: string, o: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
  key,
  metaKey: !!o.meta,
  ctrlKey: !!o.ctrl,
  altKey: !!o.alt,
  shiftKey: !!o.shift,
});

test("default bindings resolve to their actions and back", () => {
  assert.equal(actionForBinding("mod+b"), "toggle-sidebar");
  assert.equal(actionForBinding("mod+t"), "toggle-user-thinking");
  assert.equal(actionForBinding("shift+tab"), "cycle-thinking");
  assert.equal(bindingForAction("toggle-sidebar"), "mod+b");
  assert.equal(bindingForAction("cycle-thinking"), "shift+tab");
});

test("the dispatch event name is wolfpack:kbd-<action>", () => {
  assert.equal(kbdEventForAction("toggle-sidebar"), "wolfpack:kbd-toggle-sidebar");
});

test("display-only bindings never dispatch an action", () => {
  assert.equal(actionForBinding("space"), undefined);
  assert.equal(actionForBinding("tab"), undefined);
  assert.equal(bindingForAction("space-dictation"), "space");
});

test("retired session-cycle bindings fire nothing and their ids are gone", () => {
  for (const b of ["alt+arrowup", "alt+arrowdown", "alt+enter"]) assert.equal(actionForBinding(b), undefined);
  const ids = KEYBOARD_ACTIONS.map((a) => a.id as string);
  for (const id of ["cycle-session-prev", "cycle-session-next", "open-session"]) assert.ok(!ids.includes(id));
});

test("bindings display with platform glyphs", () => {
  assert.equal(formatBinding("mod+b"), IS_MAC ? "⌘B" : "Ctrl+B");
  assert.equal(formatBinding("shift+tab"), IS_MAC ? "⇧⇥" : "Shift+⇥");
  assert.equal(formatBinding("mod+shift+f"), IS_MAC ? "⌘⇧F" : "Ctrl+Shift+F");
});

test("key events normalise to binding strings", () => {
  assert.equal(eventBinding(ev("?", { shift: true })), "?");
  assert.equal(eventBinding(ev("F", { ctrl: true, shift: true })), "mod+shift+f");
  assert.equal(eventBinding(ev("Tab", { shift: true })), "shift+tab");
  assert.equal(eventBinding(ev("b", { meta: true })), "mod+b");
});

test("a keydown without a key (browser autofill) maps to no action", () => {
  const bare = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false } as unknown as KeyboardEvent;
  assert.equal(actionForBinding(eventBinding(bare)), undefined);
});
