/** Seam: src/systems/thread/views/ask/AskRecord (AskRecord): the transcript's compact Q→A record of a paged ask, TH-01.25 / TH-11.23. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { AskRecord } = await import("./ask-record.tsx");

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const card = {
  tool: "ask",
  paged: true,
  fields: [
    { id: "a", kind: "free-text", label: "Name?" },
    { id: "b", kind: "confirm", label: "Ship it?", description: "Why it matters" },
  ],
  steps: [{ fields: ["a"] }, { fields: ["b"] }],
};
const show = (props: Record<string, unknown>): HTMLElement => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<AskRecord callId="c1" card={card as never} pending={false} diagramUrl={(d: string) => `/d/${d}`} {...props} />));
  return host;
};

describe("ask-record", () => {
  it("shows one Q → A line per question under an 'answered' header", () => {
    const host = show({ closed: "answered", answer: { b: { value: true } }, pageAnswers: { a: { value: "Ada" } } });
    const lines = [...host.querySelectorAll("[data-testid=ask-record-line]")].map((l) => l.textContent);
    assert.equal(lines.length, 2);
    assert.match(lines[0]!, /Name\?.*Ada/);
    assert.match(lines[1]!, /Ship it\?.*yes/);
    assert.equal(host.querySelector("[data-testid=ask-record-header]")?.textContent, "Questions answered");
  });

  it("marks a superseded set as replaced and a blank earlier page as skipped", () => {
    const host = show({ closed: "superseded", pagesDone: 1, pageAnswers: {} });
    assert.equal(host.querySelector("[data-testid=ask-record-header]")?.textContent, "Questions replaced by your message");
    const states = [...host.querySelectorAll("[data-testid=ask-record-line]")].map((l) => l.getAttribute("data-state"));
    assert.deepEqual(states, ["skipped", "unanswered"]);
  });

  it("offers Context only for a question that has a description", () => {
    const host = show({ closed: "answered", answer: { b: { value: false } }, pageAnswers: { a: { value: "x" } } });
    assert.equal(host.querySelectorAll("[data-testid=ask-record-expand]").length, 1);
  });
});
