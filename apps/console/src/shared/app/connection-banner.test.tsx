import { mountView, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { Bar } = await import("./connection-banner.tsx");

const g = globalThis as Record<string, unknown>;
const real = g["ResizeObserver"];
afterEach(() => {
  unmountView();
  g["ResizeObserver"] = real;
});

describe("the bars' published height", () => {
  it("follows a bar that grows only by its padding, as the top inset moves to it", async () => {
    const borderBox: (() => void)[] = [];
    g["ResizeObserver"] = class {
      constructor(private fn: () => void) {}
      observe(_el: Element, o?: { box?: string }): void {
        if (o?.box === "border-box") borderBox.push(this.fn);
      }
      disconnect(): void {}
    };
    const m = await mountView(<Bar>one</Bar>, { hash: "#/", api: {} });
    const bar = m.host.querySelector("[data-bar]") as HTMLElement;
    let height = 44;
    bar.getBoundingClientRect = () => ({ height }) as DOMRect;
    height = 91;
    act(() => borderBox.forEach((fn) => fn()));
    assert.match(document.documentElement.getAttribute("style") ?? "", /--banner-h:\s*91px/);
  });
});
