/** Seam: views/ask/SettledAsk, fed the call exactly as wolfd's thread record holds it (messages.ts card-answer fold): the transcript's Q → A record of a paged ask. */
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
const { cardsOfThread } = await import("../../model/thread-cards.ts");
const { SettledAsk } = await import("./settled-ask.tsx");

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
    {
      id: "q1",
      kind: "single",
      label: "Which layout?",
      allowOther: true,
      options: [
        { label: "Inside the chat bar", value: "inside" },
        { label: "Side panel", value: "side" },
      ],
    },
    {
      id: "q2",
      kind: "multi",
      label: "Which widths?",
      allowOther: true,
      options: [
        { label: "390px phone", value: "390" },
        { label: "1440px desktop", value: "1440" },
      ],
    },
    { id: "q3", kind: "free-text", label: "Anything else?", optional: true },
  ],
  steps: [
    { title: "Layout", fields: ["q1"] },
    { title: "Widths", fields: ["q2"] },
    { title: "Notes", fields: ["q3"] },
  ],
};
const show = (call: Record<string, unknown>): HTMLElement => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<SettledAsk call={call as never} />));
  return host;
};
const lines = (host: HTMLElement): string[] => [...host.querySelectorAll("[data-testid=ask-record-line]")].map((l) => l.textContent ?? "");

describe("SettledAsk (paged)", () => {
  it("records each question with the option LABEL picked, the Other text in quotes, and the note", () => {
    // wolfd folds the card-answer onto the call: answer (every page merged), note, closed; no pageAnswers or pagesDone.
    const host = show({
      card,
      answer: { q1: { value: "inside" }, q2: { value: ["390", "tiny watch"], other: ["tiny watch"] }, q3: { value: "none" } },
      note: { text: "Ship it Monday" },
      closed: "answered",
    });
    const l = lines(host);
    assert.equal(l.length, 3);
    assert.match(l[0]!, /Which layout\?.*→.*Inside the chat bar/);
    assert.doesNotMatch(l[0]!, /inside$/);
    assert.match(l[1]!, /390px phone, other: "tiny watch"/);
    assert.match(l[2]!, /none/);
    assert.equal(host.querySelector("[data-testid=ask-record-note]")?.textContent, "NoteShip it Monday");
    assert.equal(host.querySelector("[data-testid=ask-record-header]")?.textContent, "Questions answered");
  });

  it("records a questionnaire replaced by a message as replaced, with no answers invented", () => {
    const host = show({ card, dismissed: true, closed: "superseded" });
    assert.equal(host.querySelector("[data-testid=ask-record-header]")?.textContent, "Questions replaced by your message");
    assert.equal(lines(host).length, 3);
  });

  it("records a questionnaire the wolf withdrew as withdrawn, not replaced by a message", () => {
    const { calls } = cardsOfThread({
      messages: [
        {
          id: "m",
          role: "assistant",
          text: "",
          at: 1,
          tools: [{ callId: "c1", name: "ask", args: {}, card, dismissed: true, closed: "superseded", withdrawn: true }],
        },
      ] as never,
      pendingCards: [],
    });
    const host = show(calls.c1! as never);
    assert.equal(host.querySelector("[data-testid=ask-record-header]")?.textContent, "Questions withdrawn by the wolf");
  });

  it("records a withdrawn single-page ask as withdrawn, not skipped", () => {
    const single = { tool: "ask", paged: true, fields: [{ id: "q", kind: "free-text", label: "Name?" }], steps: [{ fields: ["q"] }] };
    const host = show({ card: single, dismissed: true, closed: "superseded", withdrawn: true });
    assert.equal(host.querySelector("[data-testid=ask-record-header]")?.textContent, "Questions withdrawn by the wolf");
  });

  it("shows the answer of an answered page on a replaced questionnaire", () => {
    const host = show({ card, dismissed: true, closed: "superseded", pageAnswers: { q1: { value: "inside" } }, pagesDone: 1 });
    const l = lines(host);
    assert.match(l[0]!, /Which layout\?.*→.*Inside the chat bar/);
    assert.match(l[1]!, /Which widths\?.*→ unanswered/);
  });
});
