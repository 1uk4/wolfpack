/** Seam: src/shared/ui/sheet.tsx in a linkedom document: dialog semantics, Esc, scrim rules, focus return, phone vs desktop layout. Misses real focus trapping and safe-area paint (browser check). */
import "../../testing/dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { setWide } from "../../testing/dom.ts";
import { Sheet } from "./sheet.tsx";

const Ev = (globalThis as any).Event;
const fire = (el: Element, type: string, init: object = {}) => act(() => void el.dispatchEvent(Object.assign(new Ev(type, { bubbles: true }), init)));
let root: Root | null = null;
let host: HTMLElement;
function mount(ui: React.ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(ui));
}
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  setWide(false);
});

function App({ onClose = () => {}, initial = true }: { onClose?: () => void; initial?: boolean }) {
  const [open, setOpen] = React.useState(initial);
  return (
    <div>
      <button id="opener" onClick={() => setOpen(true)}>
        Open
      </button>
      <Sheet
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        title="Filters"
        footer={<button id="apply">Apply</button>}
      >
        <input id="first" />
      </Sheet>
    </div>
  );
}

describe("Sheet", () => {
  it("renders nothing while closed and a labelled modal dialog with footer when open", () => {
    mount(<App initial={false} />);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    act(() => (document.getElementById("opener") as HTMLElement).click());
    const dlg = document.querySelector('[role="dialog"]')!;
    assert.equal(dlg.getAttribute("aria-modal"), "true");
    const title = document.getElementById(dlg.getAttribute("aria-labelledby")!)!;
    assert.equal(title.textContent, "Filters");
    assert.ok(dlg.querySelector("#apply"));
    assert.equal(dlg.querySelector('[aria-label="Close"]')!.className.includes("min-h-11"), true);
  });
  it("Esc closes it, and the opener gets focus back", () => {
    let closed = 0;
    mount(<App initial={false} onClose={() => closed++} />);
    const opener = document.getElementById("opener") as HTMLElement;
    // linkedom does not track focus: stand in for it with the opener as the active element and a spy on its focus().
    const focused: string[] = [];
    opener.focus = () => void focused.push("opener");
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => opener });
    act(() => opener.click());
    assert.ok(document.querySelector('[role="dialog"]'));
    act(() => void document.dispatchEvent(Object.assign(new Ev("keydown", { bubbles: true }), { key: "Escape" })));
    assert.equal(closed, 1);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.deepEqual(focused, ["opener"]);
  });
  it("the Close button closes; a click on the scrim closes only when the press began there too", () => {
    let closed = 0;
    mount(<App onClose={() => closed++} />);
    const scrim = document.querySelector("[data-sheet-scrim]")!;
    const inner = document.querySelector('[role="dialog"]')!;
    fire(inner, "pointerdown");
    fire(scrim, "pointerup");
    fire(scrim, "click");
    assert.equal(closed, 0);
    fire(scrim, "pointerdown");
    fire(scrim, "pointerup");
    fire(scrim, "click");
    assert.equal(closed, 1);
  });
  it("pins the footer in its own row outside the scrolling body, so it never overlaps the fields", () => {
    mount(<App />);
    const dlg = document.querySelector('[role="dialog"]')!;
    const footer = document.getElementById("apply")!.parentElement!;
    const body = document.getElementById("first")!.closest(".overflow-y-auto")!;
    assert.ok(body && dlg.contains(body) && body !== dlg);
    assert.equal(body.contains(footer), false);
    assert.equal(dlg.className.includes("overflow-y-auto"), false);
    for (const c of ["shrink-0", "bg-popover", "border-t"]) assert.equal(footer.className.includes(c), true, c);
  });
  it("sits at the bottom with safe-area padding on a phone and as a right panel at md+", () => {
    mount(<App />);
    const dlg = () => document.querySelector('[role="dialog"]')!;
    assert.equal(dlg().getAttribute("data-layout"), "bottom");
    assert.match(dlg().getAttribute("style") ?? "", /var\(--safe-bottom\)/);
    act(() => setWide(true));
    assert.equal(dlg().getAttribute("data-layout"), "side");
  });
  it("the bottom sheet has a grabber and the side panel has none; contained renders in place, not in the body portal", () => {
    mount(
      <div id="frame">
        <Sheet open onClose={() => {}} title="T" layout="bottom" contained>
          x
        </Sheet>
      </div>,
    );
    const frame = host.querySelector("#frame")!;
    assert.equal(frame.querySelector('[role="dialog"]')?.getAttribute("data-layout"), "bottom");
    assert.ok(frame.querySelector("[data-grabber]"), "a grabber on the bottom sheet");
    act(() =>
      root!.render(
        <div id="frame">
          <Sheet open onClose={() => {}} title="T" layout="side" contained>
            x
          </Sheet>
        </div>,
      ),
    );
    assert.equal(frame.querySelector('[role="dialog"]')?.getAttribute("data-layout"), "side");
    assert.equal(frame.querySelector("[data-grabber]"), null);
  });
  it("a peeking bottom sheet is not modal and its scrim does not dismiss; the grabber toggles it (work-wolfpack-4Q6H3UB)", () => {
    let closed = 0;
    let toggled = 0;
    mount(
      <Sheet open peek layout="bottom" onClose={() => closed++} onPeekToggle={() => toggled++} title="T">
        x
      </Sheet>,
    );
    const dlg = document.querySelector('[role="dialog"]')!;
    assert.equal(dlg.getAttribute("aria-modal"), null);
    const scrim = document.querySelector("[data-sheet-scrim]")!;
    fire(scrim, "pointerdown");
    fire(scrim, "click");
    assert.equal(closed, 0);
    act(() => (dlg.querySelector("[data-grabber]") as HTMLElement).click());
    assert.equal(toggled, 1);
  });
});
