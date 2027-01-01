/** Seam: src/systems/thread/views (ToolRow): a settled thread_open hand-off draws as a card, not a tool row (TH-07.5, TH-09). */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HandoffNotice } from "./cards/thread-message.tsx";
import { ToolRow } from "./tool-row.tsx";

const draw = (result: string): string => renderToStaticMarkup(<ToolRow entry={{ callId: "c1", name: "thread_open", summary: "x", status: "done", result }} />);

describe("hand-off card", () => {
  it("replaces the tool row with a card that opens the new thread, warning when the brief was not delivered", () => {
    const html = draw("Handed off work-wolfpack-AbCdEfG1: thread howler/f9, branch feat/x, created, pointer not accepted");
    assert.equal(html.includes('data-testid="tool-row"'), false);
    assert.match(html, /data-testid="handoff-card"/);
    assert.match(html, /Handed off/);
    assert.match(html, /href="#\/threads\?id=howler%2Ff9"/);
    assert.match(html, /Brief not delivered/);
  });

  it("takes the wolf of the link from the thread the card sits in, not from the address bar", () => {
    const result = "Handed off work-wolfpack-AbCdEfG1: thread f9, branch feat/x, created, pointer accepted";
    const row = renderToStaticMarkup(<ToolRow threadId="howler/home" entry={{ callId: "c1", name: "thread_open", summary: "x", status: "done", result }} />);
    const notice = renderToStaticMarkup(
      <HandoffNotice
        threadId="howler/home"
        origin={{ outcome: "opened", body: "", handoff: { workId: "work-wolfpack-AbCdEfG1", threadId: "f9", branch: "feat/x", created: true } as never }}
      />,
    );
    for (const html of [row, notice]) assert.match(html, /href="#\/threads\?id=howler%2Ff9"/);
  });

  it("keeps the plain tool row for a refused hand-off", () => {
    const html = draw("Not handed off: no such item");
    assert.match(html, /data-testid="tool-row"/);
    assert.equal(html.includes("handoff-card"), false);
  });
});
