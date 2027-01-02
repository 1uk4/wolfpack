/** Seam: the Needs you page's answered-on-the-row cards, on a fake SDK client. */
import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";

const { NeedsYouPage } = await import("./index.tsx");

const at = (n: number) => `2026-12-0${n}T09:00:00.000Z`;
const card = (callId: string, n: number, body: object, over: object = {}) => ({
  key: `card:alpha:alpha/home:${callId}`,
  kind: "card",
  raisedAt: at(n),
  headline: (body as { title?: string }).title ?? "A card",
  wolf: "alpha",
  threadId: "alpha/home",
  callId,
  card: body,
  ...over,
});
const confirm = (extra: object = {}) => ({ id: "confirm", kind: "confirm", label: "Ship it?", ...extra });
const handoffCard = { tool: "thread_open", fields: [confirm()], meta: { row: "handoff", title: "Tidy the menu", text: "Branch from the home branch." } };
const messageCard = (id: string) => ({
  tool: "message_wolf",
  fields: [confirm()],
  meta: { row: "message", messageId: id, from: "alpha", to: "beta", text: "The build is green.\nRebase first." },
});
const handoff = card("h1", 1, handoffCard);
const message = card("wolf-message-m1", 2, messageCard("m1"));
const graduation = card("g1", 3, {
  tool: "task_graduate",
  meta: { wolf: "alpha" },
  fields: [
    {
      id: "picked",
      kind: "multi",
      label: "Pick",
      options: [
        { value: "work-demo-a", label: "First item" },
        { value: "work-demo-b", label: "Second item" },
      ],
    },
  ],
});
const ship = card("s1", 4, { tool: "task_done", fields: [confirm({ description: "Marks it done.", confirmLabel: "Ship", rejectLabel: "Not yet" })] });
const abandon = card("x1", 5, { tool: "subagent", title: "Abandon branch?", fields: [confirm({ confirmLabel: "Abandon" })] });
const twoFields = card("t1", 6, { tool: "ask", fields: [confirm(), { id: "why", kind: "free-text", label: "Why?" }] });

function fake(items: object[]) {
  const calls: unknown[] = [];
  const state = { items, error: null as Error | null, stale: [] as string[], wolves: [] as object[] };
  const answered = (what: unknown) => {
    if (state.error) throw state.error;
    calls.push(what);
  };
  const filed = (id: string, workId: string) => ({ id, workId, kind: "graduate", status: "pending", requestedBy: { wolf: "alpha" }, requestedAt: at(4) });
  const api = {
    needsYou: { list: async () => ({ items: state.items, counts: { total: state.items.length }, stale: state.stale, next: null }) },
    work: {
      listRequests: async () => ({ requests: [filed("apr-a", "work-demo-a"), filed("apr-b", "work-demo-b")] }),
      decideRequests: async (a: { body: { decisions: { id: string }[] } }) => {
        calls.push(["decide", a.body.decisions.map((d) => d.id)]);
        return { results: a.body.decisions.map((d) => ({ id: d.id, ok: true })) };
      },
    },
    threads: {
      list: async () => ({ items: [], next: null }),
      answerCard: async (a: { path: object; body: object }) => (answered(["card", a.path, a.body]), { disposition: "started" }),
    },
    messages: {
      send: async (a: { path: { id: string } }) => (answered(["send", a.path.id]), { message: { status: "sent" } }),
      decline: async (a: { path: { id: string } }) => (answered(["decline", a.path.id]), { message: { status: "declined" } }),
    },
    wolves: { list: async () => ({ items: state.wolves }) },
    presence: { get: async () => ({ machines: [] }) },
  };
  return { api, state, calls };
}
const mount = (api: unknown) => mountView(<NeedsYouPage />, { hash: "#/needs-you", api });
const press = (el: Element) =>
  act(async () => {
    (el as HTMLElement).click();
    await tick();
  });
const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const rows = (host: Element) => [...host.querySelectorAll('ul[aria-label="Needs you"] > li')];
const outcome = (row: Element) => row.querySelector('[data-testid="row-outcome"]')?.textContent;
const path = (callId: string) => ({ id: "alpha/home", callId });
const said = (value: boolean) => ({ answers: { confirm: { value } } });

describe("Needs you card rows", () => {
  afterEach(() => unmountView());

  it("answers a hand-off, a wolf message and a one-field confirm on the row, over their own routes", async () => {
    const f = fake([handoff, message, ship]);
    const m = await mount(f.api);
    const [h, msg, s] = rows(m.host) as [Element, Element, Element];
    assert.match(text(h), /Hand off: Tidy the menu/);
    assert.match(text(msg), /alpha → beta/);
    assert.equal(msg.querySelector('[data-testid="message-text"]')!.textContent, "The build is green.\nRebase first.");
    assert.match(text(s), /Marks it done\./);
    await press(button(h, /^Hand off$/)!);
    await press(button(msg, /^Send$/)!);
    await press(button(s, /^Not yet$/)!);
    assert.equal(f.calls.length, 2);
    await wait(500);
    await press(button(s, /^Confirm not yet$/)!);
    assert.deepEqual(f.calls, [
      ["card", path("h1"), said(true)],
      ["send", "m1"],
      ["card", path("s1"), said(false)],
    ]);
    assert.deepEqual([outcome(msg), outcome(s)], ["Sent", "Answered: Not yet"]);
  });

  it("disables what an offline computer must answer, not a wolf message", async () => {
    const f = fake([handoff, message, graduation, ship, twoFields]);
    f.api.threads.list = async () => ({ items: [{ id: "alpha/home", wolf: "alpha", kind: "home", title: "Home" }] as never, next: null });
    f.state.stale = ["alpha"];
    f.state.wolves = [{ name: "alpha", state: "offline" }];
    const m = await mount(f.api);
    await wait(20);
    const off = (row: Element) => [...row.querySelectorAll<HTMLInputElement | HTMLButtonElement>("button, input")].map((e) => e.disabled);
    assert.deepEqual(rows(m.host).map(off), [[true, true], [false, false], [true, true, true], [true, true], [true]]);
    assert.ok(rows(m.host).every((r) => /computer offline/.test(text(r))));
  });

  it("declines a hand-off and a message only after a confirm", async () => {
    const f = fake([card("h3", 1, handoffCard), card("wolf-message-m2", 2, messageCard("m2"))]);
    const m = await mount(f.api);
    const [h, msg] = rows(m.host) as [Element, Element];
    await press(button(h, /^Decline$/)!);
    await press(button(msg, /^Decline$/)!);
    assert.deepEqual(f.calls, []);
    await wait(500);
    await press(button(h, /^Confirm decline$/)!);
    await press(button(msg, /^Confirm decline$/)!);
    assert.deepEqual(f.calls, [
      ["card", path("h3"), said(false)],
      ["decline", "m2"],
    ]);
    assert.deepEqual([outcome(h), outcome(msg)], ["Declined", "Declined"]);
  });

  it("lists a graduation's items all ticked and starts them only after the card took the answer", async () => {
    const f = fake([graduation]);
    const m = await mount(f.api);
    const row = rows(m.host)[0]!;
    assert.match(text(row), /First item.*Second item/);
    assert.deepEqual(
      [...row.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((c) => c.checked),
      [true, true],
    );
    f.state.error = new V1ClientError("machine_offline", "no route to host", undefined, undefined, 503);
    await press(button(row, /^Approve$/)!);
    assert.equal(row.querySelector('[role="alert"]')!.textContent, "Computer offline");
    assert.deepEqual(f.calls, []);
    f.state.error = null;
    await press(button(row, /^Approve$/)!);
    await wait(20);
    assert.deepEqual(f.calls, [
      ["card", path("g1"), { answers: { picked: { value: ["work-demo-a", "work-demo-b"] } } }],
      ["decide", ["apr-a", "apr-b"]],
    ]);
  });

  it("says a second answer in plain words", async () => {
    const f = fake([card("h4", 1, handoffCard), ship, card("h2", 5, handoffCard)]);
    const m = await mount(f.api);
    const [h, s, h2] = rows(m.host) as [Element, Element, Element];
    f.state.error = new V1ClientError("conflict", "the thread is already being opened", undefined, undefined, 409);
    await press(button(h, /^Hand off$/)!);
    assert.equal(h.querySelector('[role="alert"]')!.textContent, "Already opening");
    f.state.error = new V1ClientError("not_found", "card s1", undefined, undefined, 404);
    await press(button(s, /^Ship$/)!);
    await press(button(h2, /^Hand off$/)!);
    assert.deepEqual([outcome(s), outcome(h2)], ["Already answered", "Already answered"]);
    assert.doesNotMatch(text(m.host), /card s1|already being opened/);
  });

  it("says a held answer waits, and leaves anything more than a yes or no to the chat", async () => {
    const m = await mount(fake([{ ...ship, heldAnswer: { confirm: { value: true } } }, abandon, twoFields]).api);
    const [s, x, t] = rows(m.host) as [Element, Element, Element];
    assert.equal(outcome(s), "Answered; waiting for your other answers");
    for (const row of [x, t]) assert.equal(row.querySelectorAll("button").length, 0);
  });

  it("offers the thread beside Answer for a card answered in the chat, and no dead link once its thread is gone", async () => {
    const f = fake([twoFields]);
    f.api.threads.list = async () => ({ items: [{ id: "alpha/home", wolf: "alpha", kind: "home", title: "Home" }] as never, next: null });
    const controls = (host: Element) => [...rows(host)[0]!.querySelectorAll("button, a")].map((e) => e.textContent);
    const m = await mount(f.api);
    await wait(20);
    assert.deepEqual(controls(m.host), ["Open thread", "Answer"]);
    const gone = fake([twoFields]);
    gone.state.stale = ["alpha"];
    gone.state.wolves = [{ name: "alpha", state: "offline" }];
    const off = await mount(gone.api);
    await wait(20);
    assert.deepEqual(controls(off.host), ["Answer"]);
  });
});
