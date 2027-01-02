/** Seam: src/shared/chat-bar/chat-bar-cards (lastReplyOf, useBarCards) and BarCardSurface's open-thread tap under a PaneProvider. */
import { dom, setWide } from "../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
const loc = { hash: "" };
const hist = {
  state: null as unknown,
  pushState(s: unknown, _t: string, url: string) {
    hist.state = s;
    loc.hash = url;
  },
  replaceState(s: unknown, _t: string, url: string) {
    hist.state = s;
    loc.hash = url;
  },
};
Object.assign(dom.window, { localStorage, location: loc, history: hist });

const { lastReplyOf, useBarCards, isSupersedable } = await import("./chat-bar-cards.ts");
const { BarCardSurface } = await import("./bar-card-surface.tsx");
const { PaneProvider, useLayout } = await import("../panes/pane-context.tsx");
const { SystemsProvider } = await import("../shell/systems-context.tsx");
type Systems = Parameters<typeof PaneProvider>[0]["systems"];
type Cards = ReturnType<typeof useBarCards>;
type Msgs = Parameters<typeof lastReplyOf>[0];

const msg = (role: "user" | "assistant", text: string) => ({
  id: `${role}-${text}`,
  role,
  parts: text === "" ? [{ type: "tool-x" }] : [{ type: "text", text }],
});
const card = (callId: string, extra: Record<string, unknown> = {}) => ({ callId, card: { title: callId, tool: "ask", fields: [] }, ...extra });

describe("lastReplyOf", () => {
  it("is the newest assistant text after the last user message, walking back past tool-only messages", () => {
    assert.equal(lastReplyOf([msg("user", "hi"), msg("assistant", "hello"), msg("assistant", "")] as Msgs), "hello");
    assert.equal(lastReplyOf([msg("assistant", "hello"), msg("user", "again")] as Msgs), null);
    assert.equal(lastReplyOf([] as Msgs), null);
  });
});

describe("isSupersedable", () => {
  it("leaves an owner action row open when the owner types a message: wolfd keeps it", () => {
    assert.equal(isSupersedable({ card: { tool: "message_wolf", meta: { row: "message" } } }), false);
    assert.equal(isSupersedable({ card: { tool: "task_done" } }), true);
  });
});

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  mem.clear();
  hist.state = null;
  setWide(true);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
});
const mountTree = async (el: React.ReactElement) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(el));
};

describe("useBarCards", () => {
  let cards!: Cards;
  function Probe({ session, working, k = "howler:howler/a" }: { session: Parameters<typeof useBarCards>[1]; working: boolean; k?: string }) {
    cards = useBarCards(k, session, working);
    return null;
  }

  it("a plain reply leaves a hand-off confirmation pending", async () => {
    const handoff = card("h1", { card: { tool: "thread_open", fields: [] } });
    await mountTree(<Probe session={{ cards: [handoff, card("c1")] as never, messages: [] }} working={false} />);
    await act(async () => cards.replied());
    assert.deepEqual(
      cards.pending.map((p) => p.callId),
      ["h1"],
    );
    assert.deepEqual(
      cards.superseded.map((s) => s.callId),
      ["c1"],
    );
  });

  it("a plain reply leaves a questionnaire that stays, and closes an unmarked one and a task_done card", async () => {
    const stays = card("q1", { card: { tool: "ask", paged: true, meta: { stays: true }, fields: [] } });
    const old = card("q2", { card: { tool: "ask", paged: true, fields: [] } });
    const done = card("d1", { card: { tool: "task_done", fields: [] } });
    await mountTree(<Probe session={{ cards: [stays, old, done] as never, messages: [] }} working={false} />);
    await act(async () => cards.replied());
    assert.deepEqual(
      cards.pending.map((p) => p.callId),
      ["q1"],
    );
    assert.deepEqual(
      cards.superseded.map((s) => s.callId),
      ["q2", "d1"],
    );
  });

  it("a plain reply closes the thread's own cards as superseded but keeps a subagent's", async () => {
    const own = card("c1");
    const sub = card("c2", { source: { kind: "subagent", label: "worker" } });
    await mountTree(<Probe session={{ cards: [own, sub] as never, messages: [] }} working={false} />);
    assert.deepEqual(
      cards.pending.map((p) => p.callId),
      ["c1", "c2"],
    );
    await act(async () => cards.replied());
    assert.deepEqual(
      cards.pending.map((p) => p.callId),
      ["c2"],
    );
    assert.deepEqual(
      cards.superseded.map((s) => s.callId),
      ["c1"],
    );
  });

  it("peeks the last reply once a turn ends and clears it when the next turn starts", async () => {
    const session = { cards: [], messages: [msg("user", "q"), msg("assistant", "the answer")] as Msgs };
    await mountTree(<Probe session={session} working />);
    assert.equal(cards.peek, null);
    await act(async () => root!.render(<Probe session={session} working={false} />));
    assert.equal(cards.peek, "the answer");
    await act(async () => root!.render(<Probe session={session} working />));
    assert.equal(cards.peek, null);
  });

  it("shows nothing of another thread's cards after the target changes", async () => {
    const session = { cards: [card("c1")] as unknown as Parameters<typeof useBarCards>[1]["cards"], messages: [] };
    await mountTree(<Probe session={session} working={false} />);
    await act(async () => cards.settle("c1"));
    assert.equal(cards.pending.length, 0);
    await act(async () => root!.render(<Probe session={session} working={false} k="howler:howler/b" />));
    assert.deepEqual(
      cards.pending.map((p) => p.callId),
      ["c1"],
    );
  });
});

describe("BarCardSurface", () => {
  const View = () => null;
  const systems = [
    { id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: View }] },
    { id: "work", nav: [], routes: [{ id: "work", path: "/work", title: "Work", view: View }] },
  ] as unknown as Systems;
  let layoutNow!: ReturnType<typeof useLayout>["layout"];
  function Layout() {
    layoutNow = useLayout().layout;
    return null;
  }

  it("opens the thread beside the focused pane on a tap and leaves the other pane untouched", async () => {
    loc.hash = "#/~p=%2Fwork%3Fid%3D1~%2Fwork%3Fid%3D2&r=0.5&o=0";
    const surface = { pending: [], superseded: [], peek: "the reply", error: null, setError() {}, dismissPeek() {}, settle() {}, replied() {} };
    await mountTree(
      <SystemsProvider systems={systems} hidden={[]}>
        <PaneProvider systems={systems}>
          <Layout />
          <BarCardSurface
            target={{ wolf: "howler", slug: "z", threadId: "howler/z" }}
            cards={surface}
            session={{ answerCard: async () => {}, skipCard: async () => {} }}
          />
        </PaneProvider>
      </SystemsProvider>,
    );
    const before = layoutNow.panes.map((p) => p.route);
    await act(async () => (host.querySelector('[data-testid="bar-peek-open"]') as HTMLElement).click());
    assert.equal(layoutNow.panes.length, 2);
    assert.equal(layoutNow.panes[0]!.route, before[0]);
    assert.equal(layoutNow.panes[1]!.route, "/threads?id=howler%2Fz");
    assert.equal(layoutNow.focus, 1);
  });
});
