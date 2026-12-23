/** Seam: src/shared/ui/filter-sheet.tsx: draft/apply on phone, inline live fields at md+, active-filter count. Misses layout paint (browser check). */
import "../../testing/dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { setWide } from "../../testing/dom.ts";
import { FilterSheet } from "./filter-sheet.tsx";

type F = { wolf: string; step: string };
const EMPTY: F = { wolf: "", step: "" };
const Ev = (globalThis as any).Event;
let root: Root | null = null;
let host: HTMLElement;
let applied: F[] = [];
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  setWide(false);
});

function mount(value: F) {
  applied = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <FilterSheet<F> value={value} empty={EMPTY} onApply={(v) => applied.push(v)} title="Filters">
        {(v, patch) => <button id="pick" onClick={() => patch({ wolf: "scout" })}>{`wolf=${v.wolf}`}</button>}
      </FilterSheet>,
    ),
  );
}
const click = (el: Element) => act(() => void el.dispatchEvent(new Ev("click", { bubbles: true })));
const byText = (re: RegExp) => [...document.querySelectorAll("button")].find((b) => re.test(b.textContent ?? ""))!;

describe("FilterSheet on a phone", () => {
  it("shows the active count on the trigger and applies edits to a draft only on Apply", () => {
    mount({ wolf: "", step: "plan" });
    const trigger = byText(/Filters/);
    assert.match(trigger.textContent!, /Filters \(1\)/);
    click(trigger);
    click(document.getElementById("pick")!);
    assert.equal(applied.length, 0);
    assert.match(document.getElementById("pick")!.textContent!, /wolf=scout/);
    click(byText(/^Apply$/));
    assert.deepEqual(applied, [{ wolf: "scout", step: "plan" }]);
    assert.equal(document.querySelector('[role="dialog"]'), null);
  });
  it("Reset applies the empty filters and closes", () => {
    mount({ wolf: "scout", step: "plan" });
    click(byText(/Filters/));
    click(byText(/^Reset$/));
    assert.deepEqual(applied, [EMPTY]);
  });
  it("closing without Apply drops the draft", () => {
    mount(EMPTY);
    click(byText(/Filters/));
    click(document.getElementById("pick")!);
    click(document.querySelector('[aria-label="Close"]')!);
    click(byText(/Filters/));
    assert.match(document.getElementById("pick")!.textContent!, /wolf=$/);
    assert.equal(applied.length, 0);
  });
});

describe("FilterSheet at md+", () => {
  it("renders the fields inline with no trigger and applies each edit at once", () => {
    setWide(true);
    mount(EMPTY);
    act(() => setWide(true));
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(byText(/Filters/), undefined);
    click(document.getElementById("pick")!);
    assert.deepEqual(applied, [{ wolf: "scout", step: "" }]);
  });
});
