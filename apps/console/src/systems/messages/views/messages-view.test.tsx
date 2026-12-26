/** The Messages page: the read-only log of wolf-to-wolf messages (GET /v1/messages). */
import { button, mountView, text, tick, unmountView, location } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { MessagesPage } = await import("./index.ts");
const { typeSupported } = await import("../../../shared/events/capabilities.ts");

afterEach(unmountView);

const at = "2026-12-20T10:00:00Z";
const msg = (id: string, over: Record<string, unknown>) => ({
  id,
  from: "alpha",
  to: "beta",
  text: `text of ${id}`,
  createdAt: at,
  status: "pending",
  ...over,
});
const sample = [
  msg("msg-5", { text: "first line\nsecond <b>line</b>" }),
  msg("msg-4", { status: "promoted" }),
  msg("msg-3", { status: "sent" }),
  msg("msg-2", { status: "sent", deliveredAt: at, from: "beta", to: "alpha" }),
  msg("msg-1", { status: "declined", reason: "not today" }),
];
const api = (list: (a: { query?: Record<string, string> }) => unknown) => ({
  messages: { list: async (a: { query?: Record<string, string> }) => list(a) },
  wolves: { list: async () => ({ items: [] }) },
});
const rows = (host: Element) => [...host.querySelectorAll("[aria-label='Messages between wolves'] > li")].map((li) => li.textContent ?? "");

describe("Messages page", () => {
  it("lists messages newest first with sender, recipient and the status in plain words", async () => {
    const m = await mountView(<MessagesPage />, { hash: "#/messages", api: api(() => ({ messages: sample })) });
    const got = rows(m.host);
    assert.equal(got.length, 5);
    assert.match(got[0]!, /alpha → beta.*Waiting for you.*first line/s);
    assert.match(got[1]!, /Waiting in Needs you/);
    assert.match(got[2]!, /Approved, not delivered yet/);
    assert.match(got[3]!, /beta → alpha.*Delivered/s);
    assert.match(got[4]!, /Declined/);
  });

  it("expands a row to the full text with its line breaks, as plain text, with the decline reason", async () => {
    const m = await mountView(<MessagesPage />, { hash: "#/messages", api: api(() => ({ messages: sample })) });
    const toggle = [...m.host.querySelectorAll("li button")];
    assert.equal(toggle[0]!.getAttribute("aria-expanded"), "false");
    assert.equal(m.host.querySelector("pre"), null);
    await act(async () => {
      (toggle[0] as HTMLButtonElement).click();
      (toggle[4] as HTMLButtonElement).click();
    });
    assert.equal(toggle[0]!.getAttribute("aria-expanded"), "true");
    assert.equal(m.host.querySelector("pre")!.textContent, "first line\nsecond <b>line</b>");
    assert.equal(m.host.querySelector("b"), null);
    assert.match(rows(m.host)[4]!, /Reason: not today/);
  });

  it("asks the hub for the wolf and status named in the address, and changes the address from the pickers", async () => {
    const asked: (Record<string, string> | undefined)[] = [];
    const list = (a: { query?: Record<string, string> }) => (asked.push(a.query), { messages: [] });
    const m = await mountView(<MessagesPage />, { hash: "#/messages?wolf=alpha&status=declined", api: api(list) });
    assert.deepEqual(asked.at(-1), { limit: 200, wolf: "alpha", status: "declined" });
    assert.match(text(m.host), /No messages match these filters/);
    const status = m.host.querySelector("select[aria-label='Status']") as HTMLSelectElement;
    await act(async () => {
      Object.defineProperty(status, "value", { value: "sent", configurable: true });
      status.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    assert.equal(location.hash, "#/messages?wolf=alpha&status=sent");
    await act(async () => {
      button(m.host, /Clear filters/)!.click();
    });
    assert.equal(location.hash, "#/messages");
  });

  it("says the list is cut off at 200, offering filters only while one is still unused", async () => {
    const many = (n: number) => api(() => ({ messages: Array.from({ length: n }, (_, i) => msg(`msg-${i}`, {})) }));
    const cut = async (hash: string, n: number) => {
      const m = await mountView(<MessagesPage />, { hash, api: many(n) });
      const note = [...m.host.querySelectorAll("p")].map((p) => p.textContent).find((t) => /newest/.test(t ?? ""));
      unmountView();
      return note;
    };
    assert.equal(await cut("#/messages", 199), undefined);
    assert.equal(await cut("#/messages?wolf=alpha", 200), "Showing the newest 200. Filter by wolf or status to look for any older ones.");
    assert.equal(await cut("#/messages?wolf=alpha&status=pending", 200), "Showing the newest 200. Any older ones are not shown.");
  });

  it("stops saying an approved message is still to be delivered once delivery has given up after 30 days", async () => {
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    const messages = [msg("msg-2", { status: "sent", decidedAt: daysAgo(29) }), msg("msg-1", { status: "sent", decidedAt: daysAgo(31) })];
    const m = await mountView(<MessagesPage />, { hash: "#/messages", api: api(() => ({ messages })) });
    const got = rows(m.host);
    assert.match(got[0]!, /Approved, not delivered yet/);
    assert.match(got[1]!, /Approved, not delivered(?! yet)/);
  });

  it("refetches when the hub announces a change, and asks for those events only from a hub that sends them", async () => {
    let messages = [msg("msg-1", {})];
    const m = await mountView(<MessagesPage />, { hash: "#/messages", api: api(() => ({ messages, live: true })) });
    assert.equal(typeSupported("message.*"), true);
    messages = [msg("msg-1", { status: "declined" })];
    await act(async () => {
      m.hub.emit("messages", "message.changed");
      await tick();
    });
    assert.match(rows(m.host)[0]!, /Declined/);
    unmountView();
    await mountView(<MessagesPage />, { hash: "#/messages", api: api(() => ({ messages })) });
    assert.equal(typeSupported("message.*"), false);
  });

  it("shows the failure with a retry when the hub cannot be reached", async () => {
    let down = true;
    const list = () => {
      if (down) throw new Error("failed to fetch");
      return { messages: [msg("msg-1", {})] };
    };
    const m = await mountView(<MessagesPage />, { hash: "#/messages", api: api(list) });
    assert.match(text(m.host), /Can't reach this machine to load messages/);
    down = false;
    await act(async () => {
      button(m.host, /Retry/)!.click();
      await tick();
    });
    assert.equal(rows(m.host).length, 1);
  });
});
