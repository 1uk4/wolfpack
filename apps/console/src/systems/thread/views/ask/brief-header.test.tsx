/** Seam: src/systems/thread/views/ask/brief-header (BriefHeader): headline, context bullets with long-bullet clamping, open-thread button. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
for (const k of ["KeyboardEvent", "Event", "MouseEvent", "HTMLElement", "Node"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { BriefHeader } = await import("./brief-header.tsx");

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const show = (props: Record<string, unknown>): HTMLElement => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<BriefHeader {...({ brief: { headline: "Head" }, ...props } as { brief: { headline: string } })} />));
  return host;
};
const click = (el: Element): void => void act(() => void el.dispatchEvent(new Event("click", { bubbles: true })));
const buttons = (host: HTMLElement, text: string): HTMLElement[] =>
  Array.from(host.querySelectorAll<HTMLElement>("button")).filter((b) => b.textContent === text);

describe("BriefHeader", () => {
  it("renders the headline as markdown and bullets in order; no list without context", () => {
    const host = show({ brief: { headline: "**Bold** head", context: ["one", "two"] } });
    assert.ok(host.querySelector("strong"));
    assert.deepEqual(
      Array.from(host.querySelectorAll("li")).map((l) => l.textContent),
      ["•one", "•two"],
    );
    act(() => root!.unmount());
    assert.equal(show({ brief: { headline: "H", context: [] } }).querySelector("ul"), null);
  });
  it("clamps a 161-character bullet behind more/less, not a 160-character one, each on its own", () => {
    const host = show({ brief: { headline: "H", context: ["a".repeat(160), "b".repeat(161), "c".repeat(161)] } });
    assert.equal(buttons(host, "more").length, 2);
    click(buttons(host, "more")[0]!);
    assert.equal(buttons(host, "less").length, 1);
    assert.equal(buttons(host, "less")[0]!.getAttribute("aria-expanded"), "true");
    assert.equal(buttons(host, "more").length, 1);
    click(buttons(host, "less")[0]!);
    assert.equal(buttons(host, "more").length, 2);
  });
  it("offers Open thread for more only when more is defined, calls back once, and tolerates no callback", () => {
    assert.equal(buttons(show({}), "Open thread for more").length, 0);
    act(() => root!.unmount());
    let calls = 0;
    const host = show({ brief: { headline: "H", more: "" }, onOpenThread: () => calls++ });
    click(buttons(host, "Open thread for more")[0]!);
    assert.equal(calls, 1);
    act(() => root!.unmount());
    const bare = show({ brief: { headline: "H", more: "full text" } });
    const btn = buttons(bare, "Open thread for more")[0]!;
    assert.equal(btn.getAttribute("title"), "full text");
    click(btn);
  });
  it("marks compact through an attribute", () => {
    assert.equal(show({ compact: true }).querySelector('[data-testid="brief-header"]')!.getAttribute("data-compact"), "true");
  });
});
