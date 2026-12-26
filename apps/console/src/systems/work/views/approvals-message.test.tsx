/** Seam: ApprovalsView, for a `message` request (no work item; the whole text is read before approving). */
import { button, mountView, text, unmountView } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { ApprovalsView } = await import("./approvals.tsx");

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

  it("shows how the message starts before it is opened, under a name that says it opens the whole message", async () => {
    const { host } = await mountView(<ApprovalsView />, { hash: "#/work?tab=approvals", api });
    const summary = host.querySelector("summary")!;
    assert.match(summary.textContent ?? "", /first line <i>second<\/i> yyy/);
    assert.match(summary.getAttribute("aria-label")!, /^Read the whole message: first line/);
  });

  it("never lets a demo request be decided or batch selected", async () => {
    const g = globalThis as { localStorage?: unknown };
    const before = g.localStorage;
    g.localStorage = { getItem: (k: string) => (k === "wolfpack.dev.messageDemo" ? "1" : null) };
    try {
      const none = { ...api, work: { listRequests: async () => ({ requests: [] }) } };
      const { host } = await mountView(<ApprovalsView />, { hash: "#/work?tab=approvals", api: none });
      assert.equal(button(host, /^Approve$/)!.hasAttribute("disabled"), true);
      assert.equal(button(host, /^Reject$/)!.hasAttribute("disabled"), true);
      const boxes = [...host.querySelectorAll('input[type="checkbox"]')];
      assert.deepEqual(
        boxes.map((b) => b.hasAttribute("disabled")),
        [true, true],
      );
      unmountView();
      const both = await mountView(<ApprovalsView />, { hash: "#/work?tab=approvals", api });
      const [all, real, demo] = [...both.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
      await act(async () => all!.click());
      assert.deepEqual([real!.checked, demo!.checked], [true, false]);
      assert.match(text(both.host), /1 selected/);
    } finally {
      g.localStorage = before;
    }
  });
});
