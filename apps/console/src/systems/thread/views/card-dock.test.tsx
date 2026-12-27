/** Seam: src/systems/thread/views/CardDock: a card's Answer pressed twice before the hub answers sends one request; a failure frees the card. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, afterEach, describe, it, mock } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node", "HTMLInputElement"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];
Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) });
(dom.window as unknown as Record<string, unknown>).matchMedia = (globalThis as Record<string, unknown>).matchMedia;

const { createRoot } = await import("react-dom/client");
const { CardDock } = await import("./card-dock.tsx");
const { showHandoffRows } = await import("../../../shared/chat-bar/rows/handoff-row.tsx");

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const card = {
  callId: "c1",
  threadId: "t",
  raisedAt: "2026-12-03T09:00:00.000Z",
  card: { tool: "ask", title: "Alpha", fields: [{ id: "q", kind: "free-text", label: "Beta?", default: "x" }] },
} as never;
const mount = (onAnswer: () => Promise<void>) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<CardDock cards={[card]} onAnswer={onAnswer as never} onSkip={async () => {}} />));
  return host;
};
const answerBtn = (host: HTMLElement) => [...host.querySelectorAll("button")].find((b) => /^Answer/.test(b.textContent ?? ""))!;

describe("card-dock", () => {
  it("sends one answer when Answer is pressed twice before the hub replies, then frees the card on failure", async () => {
    let calls = 0;
    let fail: (e: Error) => void = () => {};
    const host = mount(() => {
      calls++;
      return new Promise<void>((_, rej) => {
        fail = rej;
      });
    });
    await act(async () => {
      answerBtn(host).click();
      answerBtn(host).click();
    });
    assert.equal(calls, 1);
    assert.equal(answerBtn(host).hasAttribute("disabled"), true);
    await act(async () => {
      fail(new Error("alpha"));
      await Promise.resolve();
    });
    assert.equal(answerBtn(host).hasAttribute("disabled"), false);
  });
});

describe("card-dock message rows", () => {
  it("never draws a wolf message row as a card: its buttons would call wolfd, which refuses them", () => {
    const row = {
      callId: "wolf-message-msg-1",
      card: { tool: "message_wolf", title: "alpha → beta", fields: [{ id: "confirm", kind: "confirm", label: "Send?" }], meta: { row: "message" } },
    } as never;
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<CardDock cards={[row]} onAnswer={async () => {}} onSkip={async () => {}} />));
    assert.equal(host.querySelectorAll("button").length, 0);
  });
});

describe("card-dock hand-off rows", () => {
  const card = {
    callId: "handoff-x-1",
    card: { tool: "thread_open", fields: [{ id: "confirm", kind: "confirm", label: "q" }], meta: { row: "handoff", title: "Tidy" } },
  } as never;
  const draw = (calls: unknown[]) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const session = { answerHandoff: async (...a: unknown[]) => void calls.push(a), reload: async () => {} };
    act(() => root!.render(<CardDock cards={[card]} threadId="alpha/home" session={session} onAnswer={async () => {}} onSkip={async () => {}} />));
    return host;
  };
  const yes = (host: HTMLElement) => host.querySelector('button[aria-label="Hand off Tidy"]') as HTMLButtonElement | null;

  it("draws the row card's row when the chat bar is not showing that thread's rows, and answers it", async () => {
    const calls: unknown[] = [];
    const host = draw(calls);
    // The accepted press starts the row's wait for the card to change.
    mock.timers.enable({ apis: ["setTimeout"] });
    after(() => mock.timers.reset());
    await act(async () => yes(host)!.click());
    assert.deepEqual(calls, [["handoff-x-1", true]]);
  });

  it("leaves it to the chat bar when the bar shows that thread's rows", () => {
    let leave!: () => void;
    act(() => (leave = showHandoffRows("alpha/home")));
    assert.equal(draw([]).querySelectorAll("button").length, 0);
    act(() => leave());
  });
});
