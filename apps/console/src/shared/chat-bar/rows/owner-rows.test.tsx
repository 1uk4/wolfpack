/** Seam: src/shared/chat-bar/rows/owner-rows (useOwnerRows), drawn in the queued stack, against a fake hub client. */
import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";

import type { PendingCard } from "@wolfpack/protocol";

const { useOwnerRows } = await import("./owner-rows.tsx");
const { QueuedStack } = await import("../queued-stack.tsx");

const card = (id: string, body: string, to = "beta") => ({
  callId: `wolf-message-${id}`,
  card: { tool: "message_wolf", fields: [], meta: { row: "message", messageId: id, from: "alpha", to, text: body } },
});

function Harness({ cards }: { cards: unknown[] }) {
  const r = useOwnerRows({ pending: cards as PendingCard[] }, "alpha:home", { answerHandoff: async () => {}, reload: async () => {} });
  return (
    <>
      <p data-testid="left">{r.cards.pending.length}</p>
      <p data-testid="count">{r.count}</p>
      <QueuedStack rows={[]} lead={r.lead} />
    </>
  );
}

const click = async (el: Element | undefined) => {
  await act(async () => {
    (el as HTMLButtonElement).click();
    await tick(5, { settle: false });
  });
};
const named = (host: Element, label: string) => host.querySelector(`button[aria-label="${label}"]`) ?? undefined;
const rows = (host: Element) => [...host.querySelectorAll('[data-testid="owner-action-row"]')];
const mount = (cards: unknown[], messages: object) => mountView(<Harness cards={cards} />, { hash: "#/", api: { messages } });

describe("wolf message rows", () => {
  afterEach(() => unmountView());

  it("takes message cards out of the cards the wolf is answered through, several at once", async () => {
    const other = { callId: "c1", card: { tool: "ask", fields: [] } };
    const { host } = await mount([card("msg-a", "one"), other, card("msg-b", "two", "gamma")], {});
    assert.equal(host.querySelector('[data-testid="left"]')!.textContent, "1");
    assert.equal(host.querySelector('[data-testid="count"]')!.textContent, "2");
    assert.equal(rows(host).length, 2);
    assert.match(text(rows(host)[1]!), /alpha → gamma: two/);
  });

  it("shows the whole text as plain text, line breaks kept, behind a button that announces its state", async () => {
    const body = `<b>bold</b>\n${"x".repeat(3990)}`;
    const { host } = await mount([card("msg-long", body)], {});
    const toggle = named(host, "Show message from alpha to beta")!;
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    await click(toggle);
    const open = named(host, "Hide message from alpha to beta")!;
    assert.equal(open.getAttribute("aria-expanded"), "true");
    const full = host.querySelector(`[id="${open.getAttribute("aria-controls")}"]`)!;
    assert.equal(full.textContent, body);
    assert.ok(full.querySelector("b") === null);
  });

  it("sends once through the hub, shows the pending state and then drops the row without waiting for wolfd", async () => {
    const calls: unknown[] = [];
    let done!: (v: unknown) => void;
    const send = (a: unknown) => (calls.push(a), new Promise((r) => (done = r)));
    const { host } = await mount([card("msg-send", "hi")], { send });
    const status = host.querySelector('[role="status"]');
    await click(named(host, "Send message to beta"));
    await click(named(host, "Send message to beta"));
    await click(named(host, "Decline message to beta"));
    assert.deepEqual(calls, [{ path: { id: "msg-send" } }]);
    assert.equal(named(host, "Send message to beta")!.getAttribute("aria-busy"), "true");
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await act(async () => done({ message: { status: "sent" } }));
      // The same element as before the press, so a screen reader announces its new text.
      assert.ok(host.querySelector('[role="status"]') === status);
      assert.equal(status?.textContent, "Sent");
      assert.equal(named(host, "Send message to beta"), undefined);
      await act(async () => mock.timers.tick(1500));
    } finally {
      mock.timers.reset();
    }
    assert.equal(rows(host).length, 0);
    assert.ok(host.querySelector('[data-testid="queued-stack"]') === null);
    assert.equal(host.querySelector('[data-testid="count"]')!.textContent, "0");
  });

  it("stays busy and sends nothing more when the list is drawn again during a request", async () => {
    let calls = 0;
    const send = () => (calls++, new Promise(() => {}));
    const first = await mount([card("msg-remount", "hi")], { send });
    await click(named(first.host, "Send message to beta"));
    unmountView();
    const { host } = await mount([card("msg-remount", "hi")], { send });
    assert.equal(named(host, "Send message to beta")!.getAttribute("aria-busy"), "true");
    await click(named(host, "Send message to beta"));
    assert.equal(calls, 1);
  });

  it("keeps the row and shows the failure when the hub refuses, so it can be tried again", async () => {
    let n = 0;
    const decline = async () => {
      if (++n === 1) throw new Error("the hub is away");
      return { message: { status: "declined" } };
    };
    const { host } = await mount([card("msg-fail", "hi")], { decline });
    await click(named(host, "Decline message to beta"));
    assert.equal(host.querySelector('[role="alert"]')!.textContent, "Could not decline the message. Try again.");
    await click(named(host, "Decline message to beta"));
    assert.ok(host.querySelector('[role="alert"]') === null);
    assert.match(text(rows(host)[0]!), /Declined/);
  });

  it("treats a message already decided elsewhere as settled, saying how it was decided", async () => {
    const { host } = await mount([card("msg-old", "hi")], { send: async () => ({ message: { status: "declined" } }) });
    await click(named(host, "Send message to beta"));
    assert.match(text(rows(host)[0]!), /Declined/);
    assert.equal(button(host, /^Send$/), undefined);
  });
});
