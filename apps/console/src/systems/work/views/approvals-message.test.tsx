/** Seam: ApprovalsView and the needs-you Item, for a `message` request (no work item; the whole text is read before approving). */
import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { ApprovalsView } = await import("./approvals.tsx");
const { Item } = await import("../../../shared/shell/needs-you-item.tsx");

const body = `first line\n<i>second</i> ${"y".repeat(3900)}`;
const request = {
  id: "apr-1",
  kind: "message",
  messageId: "msg-1",
  from: "alpha",
  to: "beta",
  text: body,
  requestedBy: { wolf: "alpha" },
  requestedAt: "2026-12-26T09:00:00.000Z",
  preview: null,
  target: null,
  status: "pending",
};
const api = {
  work: { listRequests: async () => ({ requests: [request] }) },
  needsYou: { list: async () => ({ items: [], counts: {}, stale: [], next: null }) },
  wolves: { list: async () => ({ wolves: [] }) },
};

describe("message requests", () => {
  afterEach(() => unmountView());

  it("shows the whole message of a request as plain text, naming who it is from and to", async () => {
    const { host } = await mountView(<ApprovalsView />, { hash: "#/work?tab=approvals", api });
    assert.match(text(host), /alpha → beta/);
    const full = host.querySelector('[data-testid="message-text"]')!;
    assert.equal(full.textContent, body);
    assert.equal(full.querySelector("i"), null);
    assert.ok(host.querySelector('input[aria-label="Select message from alpha to beta"]') !== null);
  });

  it("gives the needs-you row the message text, and no Approve until that text is there", async () => {
    const item = {
      key: "approval:apr-1",
      kind: "approval" as const,
      requestId: "apr-1",
      approvalKind: "message",
      headline: "Message from alpha to beta",
      raisedAt: request.requestedAt,
    };
    let answer!: (v: unknown) => void;
    const slow = { work: { listRequests: () => new Promise((r) => (answer = r)) } };
    const view = (
      <ul>
        <Item item={item} href={null} canAct now={0} />
      </ul>
    );
    const { host } = await mountView(view, { hash: "#/", api: slow, settle: false });
    assert.match(text(host), /Message from alpha to beta/);
    assert.equal(button(host, /^Approve$/)!.hasAttribute("disabled"), true);
    await act(async () => {
      answer({ requests: [request] });
      await tick(20);
    });
    assert.equal(host.querySelector('[data-testid="message-text"]')!.textContent, body);
    assert.equal(button(host, /^Approve$/)!.hasAttribute("disabled"), false);
  });
});
