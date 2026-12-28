/** Seam: useIsWide (src/shared/ui/use-media.ts), alone and through SidePanel, in a linkedom document. Misses real focus movement between popovers (browser check). */
import "../../testing/dom";
import React, { act, Profiler } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { setWide } from "../../testing/dom.ts";
import { SidePanel } from "./side-panel.tsx";
import { useIsWide } from "./use-media.ts";

const proto = (globalThis as unknown as { HTMLElement: { prototype: { focus?: () => void } } }).HTMLElement.prototype;
const realFocus = proto.focus;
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
  proto.focus = realFocus;
  setWide(false);
});

describe("useIsWide", () => {
  for (const wide of [true, false])
    it(`is right on the first client render on a ${wide ? "wide" : "narrow"} screen, then follows a change`, () => {
      setWide(wide);
      const seen: boolean[] = [];
      function Probe() {
        seen.push(useIsWide());
        return null;
      }
      mount(<Probe />);
      assert.deepEqual(seen, [wide]);
      act(() => setWide(!wide));
      assert.equal(seen.at(-1), !wide);
    });

  it("an open side panel mounted on a wide screen never draws the phone Sheet and never moves focus", () => {
    setWide(true);
    let sheetDrawn = false;
    let focused = 0;
    proto.focus = () => void focused++;
    mount(
      <Profiler id="panel" onRender={() => (sheetDrawn ||= document.querySelector("[data-sheet-scrim]") !== null)}>
        <SidePanel open onClose={() => {}} title="Panel">
          body
        </SidePanel>
      </Profiler>,
    );
    assert.equal(host.querySelector("aside")?.getAttribute("data-layout"), "side");
    assert.equal(sheetDrawn, false);
    assert.equal(focused, 0);
  });
});
