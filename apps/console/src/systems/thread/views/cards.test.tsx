/** Seam: src/systems/thread/views/CardRegistry (CardView): one pending card in a DOM — the fallback row, and the form of a single-page ask card. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
(dom.document as unknown as Record<string, unknown>).oninput = null;
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node", "HTMLInputElement"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { CardView } = await import("./card-registry.tsx");

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const at = "2026-12-03T09:00:00.000Z";
const pending = (card: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ callId: "c1", threadId: "t", raisedAt: at, card, ...extra }) as never;
const ask = (fields: unknown[]) => ({ tool: "ask", title: "Quick one", fields });
const noop = () => {};

function show(p: unknown, onAnswer: (a: unknown) => void = noop, onSkip: () => void = noop, busy = false): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<CardView pending={p as never} busy={busy} onAnswer={onAnswer as never} onSkip={onSkip} />));
  return host;
}
const rerender = (p: unknown) => act(() => root!.render(<CardView pending={p as never} busy={false} onAnswer={noop} onSkip={noop} />));
const press = (host: HTMLElement, name: RegExp) => {
  const b = [...host.querySelectorAll("button")].find((x) => name.test(x.textContent ?? ""));
  assert.ok(b, `no button ${name}`);
  act(() => b.click());
};

// React tracks the value property on the node: set it through the prototype so the input event reads as a change.
const type = (input: HTMLInputElement, text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")?.set;
    if (set) set.call(input, text);
    else input.value = text;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });

describe("CardView", () => {
  it("shows a plain row for a card kind it cannot render yet, instead of crashing", () => {
    const host = show(pending({ tool: "task_graduate", fields: [{ id: "g", kind: "graph", label: "Graph" }] }));
    assert.match(host.textContent ?? "", /This card opens in a later version/);
    assert.equal(host.querySelector("button"), null);
  });

  it("shows a paged ask card as the fallback row (the sheet comes later)", () => {
    const host = show(pending({ tool: "ask", paged: true, steps: [{ fields: ["q"] }], fields: [{ id: "q", kind: "free-text", label: "Why?" }] }));
    assert.match(host.textContent ?? "", /This card opens in a later version/);
  });

  it("answers with the typed text and the picked option, and skips on Skip", () => {
    let answered: unknown = null;
    let skipped = 0;
    const host = show(
      pending(
        ask([
          { id: "why", kind: "free-text", label: "Why?" },
          {
            id: "pick",
            kind: "single",
            label: "Which?",
            allowOther: false,
            options: [
              { label: "Red", value: "red" },
              { label: "Blue", value: "blue" },
            ],
          },
        ]),
      ),
      (a) => {
        answered = a;
      },
      () => {
        skipped++;
      },
    );
    const input = host.querySelector("input[type='text'], textarea") as HTMLInputElement;
    type(input, "because");
    press(host, /^Blue/);
    press(host, /^Answer/);
    assert.deepEqual(answered, { why: { value: "because" }, pick: { value: "blue" } });
    press(host, /^Skip/);
    assert.equal(skipped, 1);
  });

  it("keeps a default the user cleared cleared after the card is refetched", () => {
    const card = ask([{ id: "why", kind: "free-text", label: "Why?", default: "because" }]);
    const host = show(pending(card));
    const input = () => host.querySelector("input[type='text'], textarea") as HTMLInputElement;
    assert.equal(input().value, "because");
    type(input(), "");
    rerender(pending(card)); // a refetch: a new object for the same card
    assert.equal(input().value, "");
  });

  it("seeds the form from a held answer and says it is held", () => {
    const host = show(pending(ask([{ id: "why", kind: "free-text", label: "Why?" }]), { heldAnswer: { why: { value: "held text" } } }));
    assert.equal((host.querySelector("input[type='text'], textarea") as HTMLInputElement).value, "held text");
    assert.match(host.textContent ?? "", /held/i);
  });

  it("disables both buttons while an action is in flight", () => {
    const host = show(pending(ask([{ id: "why", kind: "free-text", label: "Why?", default: "x" }])), noop, noop, true);
    const buttons = [...host.querySelectorAll("button")];
    assert.ok(buttons.length >= 2);
    assert.ok(buttons.every((b) => b.hasAttribute("disabled")));
    const answerBtn = buttons.find((b) => /^Answer/.test(b.textContent ?? ""))!;
    assert.equal(answerBtn.querySelector("[data-testid=busy-spinner]") !== null, true);
    assert.match(answerBtn.textContent ?? "", /Answer/);
  });
});
