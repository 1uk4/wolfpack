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
    } finally {
      g.localStorage = before;
    }
  });

  it("says why the needs-you row has no text, keeps Approve off and loads it on Retry", async () => {
    const item = {
      key: "approval:apr-1",
      kind: "approval" as const,
      requestId: "apr-1",
      approvalKind: "message",
      headline: "Message from alpha to beta",
      raisedAt: request.requestedAt,
    };
    let n = 0;
    const flaky = {
      work: {
        listRequests: async () => {
          if (++n === 1) throw new Error("the hub is away");
          return { requests: [request] };
        },
      },
    };
    const { host } = await mountView(
      <ul>
        <Item item={item} href={null} canAct now={0} />
      </ul>,
      { hash: "#/", api: flaky },
    );
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /the hub is away/);
    assert.equal(button(host, /^Approve$/)!.hasAttribute("disabled"), true);
    await act(async () => {
      button(host, /^Retry$/)!.click();
      await tick(20);
    });
    assert.equal(host.querySelector('[data-testid="message-text"]')?.textContent, body);
    assert.equal(host.querySelector('[role="alert"]'), null);
    assert.equal(button(host, /^Approve$/)!.hasAttribute("disabled"), false);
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
