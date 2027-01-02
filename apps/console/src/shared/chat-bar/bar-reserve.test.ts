import { test } from "node:test";
import assert from "node:assert/strict";
import { barCardClass, barReserve, floatingBottom, viewportBottom } from "./bar-reserve";

test("wide: reserves the bar height plus 32px", () => {
  assert.equal(barReserve(100.2, 600, true, 800), "133px");
});

test("phone with overflow: reserves from the bar's top edge to the viewport bottom", () => {
  assert.equal(barReserve(80, 500, false, 844), "344px");
});

test("the visible app ends at the shell's bottom edge, so the keyboard below it is not reserved", () => {
  const shell = { getBoundingClientRect: () => ({ bottom: 500 }) };
  Object.assign(globalThis, { window: { innerHeight: 844 }, document: { querySelector: () => shell } });
  assert.equal(viewportBottom(), 500);
  shell.getBoundingClientRect = () => ({ bottom: 0 });
  assert.equal(viewportBottom(), 844);
});

test("sheet: bottom is the keyboard inset itself", () => {
  assert.equal(floatingBottom(300, true), 300);
});

test("keyboard inset above zero: floats over the keyboard", () => {
  assert.equal(floatingBottom(300, false), "calc(300px + 0.5rem)");
});

test("keyboard inset 0: floats above the tab bar and safe area", () => {
  assert.equal(floatingBottom(0, false), "calc(max(var(--tab-bar-h, 0px), var(--safe-bottom, 0px)) + 0.5rem)");
});

test("sheet card is transparent; a floating drop-hover card is ringed", () => {
  assert.equal(barCardClass(true, false, false), "contents");
  assert.match(barCardClass(false, false, true), /ring-2/);
});
