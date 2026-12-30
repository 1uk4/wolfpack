import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";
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
    connectionId: "cn-1",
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

  const page = async (pending: () => Promise<unknown>) => {
    const api = {
      work: { listRequests: async (a: { query: { include: string } }) => (a.query.include === "tool_call" ? pending() : { requests: [] }) },
      needsYou: { list: async () => ({ items: [], counts: {}, stale: [], next: null }) },
      wolves: { list: async () => ({ items: [] }) },
    };
    return (await mountView(<ApprovalsView />, { hash: "#/work?tab=approvals", api, settle: false })).host;
  };

  it("does not say nothing is waiting while the pending calls load", async () => {
    const host = await page(() => new Promise(() => {}));
    assert.match(text(host), /Loading tool calls/);
    assert.doesNotMatch(text(host), /Nothing is waiting/);
  });

  it("shows a failed load of pending calls with a retry that reads them again", async () => {
    let down = true;
    const host = await page(async () => {
      if (down) throw new Error("boom");
      return { requests: [] };
    });
    await act(async () => tick());
    assert.doesNotMatch(text(host), /Nothing is waiting/);
    down = false;
    await act(async () => {
      button(host, /^Retry$/)!.click();
      await tick();
    });
    assert.match(text(host), /Nothing is waiting/);
  });

  it("shows one error when both lists fail, and its retry reads both again", async () => {
    let down = true;
    const reads: string[] = [];
    const api = {
      work: {
        listRequests: async (a: { query: { include?: string } }) => {
          reads.push(a.query.include ?? "rows");
          if (down) throw new Error("boom");
          return { requests: [] };
        },
      },
      needsYou: { list: async () => ({ items: [], counts: {}, stale: [], next: null }) },
      wolves: { list: async () => ({ items: [] }) },
    };
    const { host } = await mountView(<ApprovalsView />, { hash: "#/work?tab=approvals", api, settle: false });
    await act(async () => tick());
    const retries = () => [...host.querySelectorAll("button")].filter((b) => b.textContent === "Retry");
    assert.equal(retries().length, 1);
    down = false;
    reads.length = 0;
    await act(async () => {
      retries()[0]!.click();
      await tick();
    });
    assert.equal(reads.length, 2);
    assert.ok(reads.includes("tool_call"));
    assert.match(text(host), /Nothing is waiting/);
  });

  it("still shows the other list when only one fails", async () => {
    const api = {
      work: {
        listRequests: async (a: { query: { include?: string } }) => {
          if (a.query.include === "tool_call") return { requests: [call] };
          throw new Error("boom");
        },
        getRequest: async () => ({ request: call }),
      },
      needsYou: { list: async () => ({ items: [], counts: {}, stale: [], next: null }) },
      wolves: { list: async () => ({ items: [] }) },
    };
    const { host } = await mountView(<ApprovalsView />, { hash: "#/work?tab=approvals", api });
    assert.ok(host.querySelector('[data-testid="tool-args"]'));
    assert.ok(button(host, /^Retry$/));
  });

  it("says nothing is waiting on an older hub that has no tool calls", async () => {
    const host = await page(async () => {
      throw Object.assign(new Error("Unrecognized key"), { code: "invalid_request" });
    });
    await act(async () => tick());
    assert.match(text(host), /Nothing is waiting/);
  });
});
