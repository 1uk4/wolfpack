/** Seam: src/shared/chat-bar/rows/owner-rows (useOwnerRows) for hand-off cards, drawn in the queued stack, with a fake session and hub client. */
import { mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";

import type { PendingCard } from "@wolfpack/protocol";

const { useOwnerRows } = await import("./owner-rows.tsx");
const { QueuedStack } = await import("../queued-stack.tsx");

/** The card wolfd raises today: paged, the item only in the question text. */
const paged = (id: string) => ({
  callId: id,
  raisedAt: "2026-12-03T09:00:00.000Z",
  card: {
    tool: "thread_open",
    paged: true,
    fields: [{ id: "confirm", kind: "confirm", label: "Hand off work-wolfpack-abc1234 Fix the bar to its thread?", description: "Opens its own thread." }],
  },
});
/** The row card: not paged, everything in meta. */
const rowCard = (id: string) => ({
  callId: id,
  raisedAt: "2026-12-03T09:00:01.000Z",
  card: {
    tool: "thread_open",
    fields: [{ id: "confirm", kind: "confirm", label: "q" }],
    meta: { row: "handoff", workId: "work-wolfpack-def5678", title: "Tidy the menu", text: "Branch from the home branch." },
  },
});

type Answer = (callId: string, yes: boolean) => Promise<unknown>;
let reloads = 0;
const reload = async () => void reloads++;
function Harness({ cards, answer }: { cards: unknown[]; answer: Answer }) {
  const r = useOwnerRows({ pending: cards as PendingCard[] }, "alpha:home", { answerHandoff: answer as never, reload });
  return (
    <>
      <p data-testid="left">{r.cards.pending.length}</p>
      <p data-testid="count">{r.count}</p>
      <QueuedStack rows={[]} lead={r.lead} />
    </>
  );
}

const hubCalls: unknown[] = [];
const hub = async (a: unknown) => (hubCalls.push(a), { message: { status: "sent" } });
const mount = (cards: unknown[], answer: Answer = async () => undefined) =>
  mountView(<Harness cards={cards} answer={answer} />, { hash: "#/", api: { messages: { send: hub, decline: hub } } });
const click = async (el: Element | undefined) => {
  await act(async () => {
    (el as HTMLButtonElement).click();
    await tick(5, { settle: false });
  });
};
const named = (host: Element, label: string) => host.querySelector(`button[aria-label="${label}"]`) ?? undefined;
const rows = (host: Element) => [...host.querySelectorAll('[data-testid="owner-action-row"]')];
const send = (title: string) => `Hand off ${title}`;
const decline = (title: string) => `Decline hand-off of ${title}`;
const isDisabled = (host: Element, label: string) => named(host, label)!.hasAttribute("disabled");
const alert = (host: Element) => host.querySelector('[role="alert"]')?.textContent;
const failure = (message: string, extra: object = {}) => Object.assign(new Error(message), extra);
const withMeta = (card: ReturnType<typeof rowCard>, meta: object) => ({ ...card, card: { ...card.card, meta: { ...card.card.meta, ...meta } } });
const OLD = "work-wolfpack-abc1234 Fix the bar";

describe("hand-off rows", () => {
  afterEach(() => unmountView());

  it("draws both card shapes as rows above message rows, outside the cards and the waiting count", async () => {
    const message = {
      callId: "wolf-message-m0",
      card: { tool: "message_wolf", fields: [], meta: { row: "message", messageId: "m0", from: "alpha", to: "beta", text: "hi" } },
    };
    const { host } = await mount([message, paged("h-old"), rowCard("h-new")]);
    assert.equal(host.querySelector('[data-testid="left"]')!.textContent, "0");
    assert.equal(host.querySelector('[data-testid="count"]')!.textContent, "1");
    assert.equal(rows(host).length, 3);
    assert.match(text(rows(host)[0]!), /Hand off: work-wolfpack-abc1234 Fix the bar/);
    assert.match(text(rows(host)[1]!), /Hand off: Tidy the menu/);
    assert.match(text(rows(host)[2]!), /alpha → beta: hi/);
    await click(named(host, "Show hand-off of Tidy the menu"));
    assert.match(text(rows(host)[1]!), /Branch from the home branch\./);
    await click(named(host, `Show hand-off of ${OLD}`));
    assert.match(text(rows(host)[0]!), /Opens its own thread\./);
  });

  it("names the row by the whole question when it lacks the usual wrapper", async () => {
    const odd = paged("h-odd");
    odd.card.fields[0]!.label = "Open work-wolfpack-abc1234 now";
    const { host } = await mount([odd]);
    assert.match(text(rows(host)[0]!), /Hand off: Open work-wolfpack-abc1234 now/);
  });

  it("shows Opening with nothing pressable when the card says so", async () => {
    const calls: unknown[] = [];
    const { host } = await mount([withMeta(rowCard("h-opening"), { state: "opening" })], async (...a) => calls.push(a));
    assert.match(text(rows(host)[0]!), /Opening…/);
    assert.equal(isDisabled(host, send("Tidy the menu")), true);
    assert.equal(isDisabled(host, decline("Tidy the menu")), true);
    assert.deepEqual(calls, []);
  });

  it("stays busy after a yes, through redraws, until the card changes; then shows the card's error, retries, and leaves with the card", async () => {
    const calls: unknown[] = [];
    const answer: Answer = async (...a) => calls.push(a);
    const card = rowCard("h-life");
    const press = send("Tidy the menu");
    let { host } = await mount([card], answer);
    await click(named(host, press));
    unmountView();
    ({ host } = await mount([card], answer));
    assert.equal(isDisabled(host, press), true);
    await click(named(host, press));
    assert.deepEqual(calls, [["h-life", true]]);
    unmountView();
    const failed = withMeta(card, { error: "The worktree could not be made." });
    ({ host } = await mount([failed], answer));
    assert.equal(alert(host), "The worktree could not be made.");
    await click(named(host, press));
    assert.equal(calls.length, 2);
    // The same error again after an accepted press: the card's word stands.
    assert.equal(isDisabled(host, press), false);
    unmountView();
    ({ host } = await mount([], answer));
    assert.equal(rows(host).length, 0);
    assert.deepEqual(hubCalls, []);
  });

  for (const [name, card] of [
    ["paged", paged("h-fail-old")],
    ["row", rowCard("h-fail-new")],
  ] as const)
    it(`keeps a still-listed ${name} card after any failure, in plain words, and lets it be pressed again`, async () => {
      const title = name === "paged" ? OLD : "Tidy the menu";
      let n = 0;
      const errors = [
        failure("card x", { status: 404, code: "not_found" }),
        failure("card x is already being submitted", { status: 409, code: "conflict" }),
        failure("POST /v1/threads got no response within 20000 ms", { code: "timeout" }),
      ];
      const { host } = await mount([card], async () => Promise.reject(errors[n++]));
      for (let i = 0; i < errors.length; i++) {
        await click(named(host, send(title)));
        assert.equal(alert(host), ["Already answered", "Already opening", "Could not hand off. Try again."][i]);
        assert.equal(isDisabled(host, send(title)), false);
      }
      assert.equal(n, 3);
    });

  it("says a held answer is waiting for the other answers and lets it be changed", async () => {
    const calls: unknown[] = [];
    const { host } = await mount([{ ...paged("h-held"), heldAnswer: { confirm: { value: true } } }], async (...a) => calls.push(a));
    assert.match(text(rows(host)[0]!), /Waiting for your other answers/);
    await click(named(host, decline(OLD)));
    assert.deepEqual(calls, [["h-held", false]]);
  });

  it("frees a row card whose answer is held, so it can be changed", async () => {
    const calls: unknown[] = [];
    const answer: Answer = async (...a) => calls.push(a);
    const card = rowCard("h-queued");
    let { host } = await mount([card], answer);
    await click(named(host, send("Tidy the menu")));
    unmountView();
    ({ host } = await mount([{ ...card, heldAnswer: { confirm: { value: true } } }], answer));
    assert.match(text(rows(host)[0]!), /Waiting for your other answers/);
    assert.equal(isDisabled(host, decline("Tidy the menu")), false);
  });

  it("forgets a press once the card has said something else", async () => {
    const card = rowCard("h-restart");
    let { host } = await mount([card]);
    await click(named(host, send("Tidy the menu")));
    unmountView();
    ({ host } = await mount([withMeta(card, { state: "opening" })]));
    unmountView();
    ({ host } = await mount([card]));
    assert.equal(isDisabled(host, send("Tidy the menu")), false);
  });

  it("reads the thread again when an accepted press changes nothing, then frees the row and says so", async () => {
    const calls: unknown[] = [];
    const { host } = await mount([rowCard("h-silent")], async (...a) => calls.push(a));
    const press = () => act(async () => (named(host, send("Tidy the menu")) as HTMLButtonElement).click());
    reloads = 0;
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await press();
      await act(async () => mock.timers.tick(29_000));
      assert.equal(isDisabled(host, send("Tidy the menu")), true);
      assert.equal(reloads, 0);
      await act(async () => mock.timers.tick(1000));
    } finally {
      mock.timers.reset();
    }
    assert.equal(reloads, 1);
    assert.equal(isDisabled(host, send("Tidy the menu")), false);
    assert.match(text(rows(host)[0]!), /Nothing has changed yet\. You can press again\./);
    await click(named(host, send("Tidy the menu")));
    assert.equal(calls.length, 2);
  });
});
