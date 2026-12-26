/** Seam: src/shared/ui/tabs.tsx in a linkedom document. Misses visuals and overflow scrolling. */
import "../../testing/dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { Tabs } from "./tabs.tsx";

const items = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
  { id: "c", label: "Gamma" },
];
function mount(value: string, got: string[]): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => createRoot(host).render(<Tabs label="Sections" items={items} value={value} onChange={(id) => got.push(id)} />));
  return host;
}

describe("Tabs", () => {
  it("marks only the current tab selected and focusable, and reports a clicked tab", () => {
    const got: string[] = [];
    const host = mount("b", got);
    const tabs = [...host.querySelectorAll('[role="tab"]')] as HTMLElement[];
    assert.deepEqual(
      tabs.map((t) => t.getAttribute("aria-selected")),
      ["false", "true", "false"],
    );
    assert.deepEqual(
      tabs.map((t) => t.getAttribute("tabindex")),
      ["-1", "0", "-1"],
    );
    act(() => tabs[2]!.click());
    assert.deepEqual(got, ["c"]);
  });
  it("moves to the next and previous tab with the arrow keys, wrapping at the ends", () => {
    const got: string[] = [];
    const host = mount("c", got);
    const list = host.querySelector('[role="tablist"]') as HTMLElement;
    const key = (k: string) =>
      act(() => {
        list.dispatchEvent(Object.assign(new Event("keydown", { bubbles: true }), { key: k })); /* linkedom has no KeyboardEvent */
      });
    key("ArrowRight");
    key("ArrowLeft");
    assert.deepEqual(got, ["a", "b"]);
  });
  it("Home and End jump to the first and last tab, and focus follows the key", () => {
    const got: string[] = [];
    const host = mount("b", got);
    const list = host.querySelector('[role="tablist"]') as HTMLElement;
    const key = (k: string) =>
      act(() => {
        list.dispatchEvent(Object.assign(new Event("keydown", { bubbles: true }), { key: k }));
      });
    const focused: string[] = [];
    for (const t of host.querySelectorAll<HTMLElement>('[role="tab"]'))
      t.focus = () => {
        focused.push(t.textContent ?? "");
      }; // linkedom has no focus tracking
    key("End");
    key("Home");
    assert.deepEqual(focused, ["Gamma", "Alpha"]);
    assert.deepEqual(got, ["c", "a"]);
  });
  it("sets aria-controls only when a tab names its panel", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    act(() =>
      createRoot(host).render(
        <Tabs
          label="S"
          items={[
            { id: "a", label: "A", controls: "panel-a" },
            { id: "b", label: "B" },
          ]}
          value="a"
          onChange={() => {}}
        />,
      ),
    );
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    assert.deepEqual(
      tabs.map((t) => t.getAttribute("aria-controls")),
      ["panel-a", null],
    );
  });
});
