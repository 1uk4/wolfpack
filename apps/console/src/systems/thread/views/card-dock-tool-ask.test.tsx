import { button, mountView, unmountView } from "../../../testing/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

const { CardDock } = await import("./card-dock.tsx");
const { showHandoffRows } = await import("../../../shared/chat-bar/rows/handoff-row.tsx");

afterEach(unmountView);

const card = { callId: "c1", card: { tool: "service_call", fields: [], meta: { row: "tool-ask", askId: "ask-1" } } } as never;
const action = {
  wolf: "alpha",
  connectionId: "cn-1",
  service: "other",
  origin: "https://tools.example.com",
  tool: "send_message",
  argsJson: "{}",
  emailGuests: false,
};
const record = { id: "ask-1", action, state: "pending", expiresAt: "2026-12-31T09:00:00.000Z" };
const api = { work: { getRequest: async () => ({ request: { kind: "tool_call", ask: record } }) } };
const dock = () =>
  mountView(<CardDock cards={[card]} onAnswer={async () => {}} onSkip={async () => {}} threadId="alpha:t1" session={{} as never} />, { hash: "#/", api });

test("draws a waiting tool call only while the chat bar does not", async () => {
  const alone = await dock();
  assert.ok(button(alone.host, /^Allow once$/));
  unmountView();
  const hide = showHandoffRows("alpha:t1");
  try {
    const inBar = await dock();
    assert.equal(Boolean(button(inBar.host, /^Allow once$/)), false);
  } finally {
    hide();
  }
});
