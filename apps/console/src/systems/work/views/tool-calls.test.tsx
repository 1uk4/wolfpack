import { button, mountView, text, unmountView } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { ApprovalsView } = await import("./approvals.tsx");

const common = { requestedBy: { wolf: "alpha" }, requestedAt: "2026-12-30T09:00:00.000Z", preview: null, target: null, status: "pending" };
const archive = { ...common, id: "apr-1", kind: "archive", workId: "work-demo-abc1234" };
const record = {
  id: "ask-1",
  action: {
    wolf: "alpha",
    service: "other",
    origin: "https://tools.example.com",
    tool: "send_message",
    argsJson: '{"text":"hello"}',
    summary: "Send a message",
    emailGuests: false,
  },
  state: "pending",
  expiresAt: "2026-12-31T09:00:00.000Z",
};
const call = { ...common, id: "ask-1", kind: "tool_call", ask: record };

describe("tool calls on the Approvals page", () => {
  afterEach(() => unmountView());

  it("shows the exact call and leaves it out of select all and batch approve", async () => {
    const batches: unknown[] = [];
    const api = {
      work: {
        listRequests: async (a: { query: { include: string } }) => ({ requests: a.query.include === "tool_call" ? [archive, call] : [archive] }),
        getRequest: async () => ({ request: call }),
        decideRequests: async (a: unknown) => (batches.push(a), { results: [] }),
        get: async () => ({ item: {} }),
      },
      needsYou: { list: async () => ({ items: [], counts: {}, stale: [], next: null }) },
      wolves: { list: async () => ({ items: [] }) },
    };
    const { host } = await mountView(<ApprovalsView />, { hash: "#/work?tab=approvals", api });
    assert.match(host.querySelector('[data-testid="tool-args"]')!.textContent!, /"text": "hello"/);
    const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    assert.equal(boxes.length, 2);
    await act(async () => boxes[0]!.click());
    assert.match(text(host), /1 selected/);
    await act(async () => button(host, /^Approve selected$/)!.click());
    assert.deepEqual(batches, [{ body: { decisions: [{ id: "apr-1", action: "approve" }] } }]);
  });
});
