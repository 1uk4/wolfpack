/** Seam: src/shared/ui/controls.tsx (Switch, Slider) in a linkedom document. Misses pointer drags and visuals. */
import "../../testing/dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Slider, Switch } from "./controls.tsx";

function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => createRoot(host).render(node));
  return host;
}

describe("Switch", () => {
  it("reports the opposite state on click and exposes it as aria-checked", () => {
    const got: boolean[] = [];
    const host = mount(<Switch label="Motion" checked={false} onCheckedChange={(v) => got.push(v)} />);
    const sw = host.querySelector('[role="switch"]')!;
    assert.equal(sw.getAttribute("aria-checked"), "false");
    act(() => (sw as HTMLElement).click());
    assert.deepEqual(got, [true]);
    assert.equal(renderToStaticMarkup(<Switch label="Motion" checked onCheckedChange={() => {}} />).includes('aria-checked="true"'), true);
  });
  it("does nothing when disabled", () => {
    let n = 0;
    const host = mount(<Switch label="Motion" checked disabled onCheckedChange={() => n++} />);
    act(() => (host.querySelector("button") as HTMLElement).click());
    assert.equal(n, 0);
  });
  it("shows its label on a row when `row` is set", () => {
    assert.match(renderToStaticMarkup(<Switch row label="Motion" checked onCheckedChange={() => {}} />), /<span[^>]*>Motion<\/span>/);
  });
});

describe("Slider", () => {
  it("puts label and value on one line, the range below, and passes numbers on change", async () => {
    const got: number[] = [];
    const host = mount(<Slider label="Charge" min={0} max={100} step={1} value={40} onChange={(n) => got.push(n)} />);
    const head = host.querySelector("[data-slider-head]")!;
    assert.match(head.textContent ?? "", /Charge/);
    assert.match(head.textContent ?? "", /40/);
    const input = host.querySelector('input[type="range"]') as HTMLInputElement;
    assert.equal(input.getAttribute("aria-label"), "Charge");
    assert.match(input.className, /wp-range/);
    // React tracks the value on the instance; go through the prototype setter so the change is seen, as a user edit would be.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, "55");
    await act(async () => {
      input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    assert.deepEqual(got, [55]);
  });
  it("the dense look names its range, shows the display text, and passes numbers on change", async () => {
    const got: number[] = [];
    const host = mount(<Slider dense label="Charge" min={0} max={100} step={1} value={40} display="40%" onChange={(n) => got.push(n)} />);
    assert.match(host.textContent ?? "", /Charge/);
    assert.match(host.textContent ?? "", /40%/);
    const input = host.querySelector('input[type="range"]') as HTMLInputElement;
    assert.equal(input.getAttribute("aria-label"), "Charge");
    assert.match(input.className, /graph-range/);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, "70");
    await act(async () => {
      input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    assert.deepEqual(got, [70]);
  });
});
