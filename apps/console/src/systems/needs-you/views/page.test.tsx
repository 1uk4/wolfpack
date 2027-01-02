/** Seam: the Needs you page on a fake SDK client. */
import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";

const { NeedsYouPage } = await import("./index.tsx");

const at = (n: number) => `2026-12-0${n}T09:00:00.000Z`;
const item = (key: string, kind: string, n: number, headline: string, over: object = {}) => ({ key, kind, raisedAt: at(n), headline, ...over });
const approval = (rid: string, kind: string, n: number, over: object = {}) =>
  item(`approval:${rid}`, "approval", n, `${kind} approval: ${rid}`, {
    requestId: rid,
    approvalKind: kind,
    title: `Title ${rid}`,
    workId: "work-demo-abc1234",
    ...over,
  });
const request = (id: string, kind: string, over: object = {}) => ({
  id,
  kind,
  workId: "work-demo-abc1234",
  requestedBy: { wolf: "alpha" },
  requestedAt: at(1),
  preview: null,
  target: null,
  status: "pending",
  ...over,
});
const body = `first line\n<i>second</i> ${"y".repeat(300)}`;
const ask = {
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
  expiresAt: at(9),
};

function fake(items: object[], requests: object[] = []) {
  const state = { items, next: null as string | null, approveError: null as Error | null, stale: [] as string[], wolves: [] as object[] };
  const calls: unknown[] = [];
  const api = {
    needsYou: {
      list: async (a: { query: { cursor?: string } }) =>
        a.query.cursor
          ? { items: [item("card:b:t:c9", "card", 9, "On page two")], counts: { total: state.items.length + 1 }, stale: [], next: null }
          : { items: state.items, counts: { total: state.items.length }, stale: state.stale, next: state.next },
    },
    work: {
      listRequests: async () => ({ requests }),
      getRequest: async () => ({ request: { id: "ask-1", kind: "tool_call", ask } }),
      approveRequest: async (a: { path: { rid: string } }) => {
        if (state.approveError) throw state.approveError;
        calls.push(["approve", a.path.rid]);
        return {};
      },
      rejectRequest: async (a: { path: { rid: string } }) => (calls.push(["reject", a.path.rid]), {}),
      decideRequests: async (a: { body: { decisions: { id: string }[] } }) => {
        calls.push(["many", a.body.decisions]);
        return { results: a.body.decisions.map((d) => ({ id: d.id, ok: true })) };
      },
      clearLoopAttention: async (a: { path: { id: string } }) => (calls.push(["clear", a.path.id]), {}),
    },
    threads: { list: async () => ({ items: [], next: null }) },
    wolves: { list: async () => ({ items: state.wolves }) },
    presence: { get: async () => ({ machines: [] }) },
  };
  return { api, state, calls };
}
const mount = (api: unknown) =>
  mountView(
    <React.StrictMode>
      <NeedsYouPage />
    </React.StrictMode>,
    { hash: "#/needs-you", api },
  );
const press = (el: Element) =>
  act(async () => {
    (el as HTMLElement).click();
    await tick();
  });
const rows = (host: Element) => [...host.querySelectorAll('ul[aria-label="Needs you"] > li')];
const rowOf = (host: Element, re: RegExp) => rows(host).find((r) => re.test(text(r)))!;

describe("Needs you page", () => {
  afterEach(() => unmountView());

  it("lists every kind once, in the hub's order, with message text and exact tool arguments", async () => {
    const f = fake(
      [
        item("card:a:t:c1", "card", 1, "Pick a name", { wolf: "alpha", threadId: "t" }),
        approval("apr-1", "archive", 2),
        approval("apr-2", "message", 3, { title: undefined, workId: undefined }),
        approval("ask-1", "tool_call", 4, { workId: undefined }),
        item("conflict:apr-3", "conflict", 5, "Conflict: Merge", { requestId: "apr-3", approvalKind: "conflict", title: "Merge", workId: "work-demo-abc1234" }),
        item("loop:work-demo-loop", "loop", 6, "Nightly: failed", { workId: "work-demo-loop" }),
      ],
      [request("apr-2", "message", { messageId: "m1", from: "alpha", to: "beta", text: body })],
    );
    const m = await mount(f.api);
    const got = rows(m.host).map((r) => text(r));
    assert.equal(got.length, 6);
    [/Pick a name/, /Title apr-1/, /alpha → beta/, /send_message/, /Merge/, /Nightly: failed/].forEach((re, i) => assert.match(got[i]!, re));
    assert.equal(m.host.querySelector('[data-testid="message-text"]')!.textContent, body);
    assert.match(m.host.querySelector('[data-testid="tool-args"]')!.textContent!, /"text": "hello"/);
    assert.equal(
      rowOf(m.host, /Title apr-1/)
        .querySelector("[data-answer] a")!
        .getAttribute("href"),
      "#/work?id=work-demo-abc1234",
    );
    assert.ok(rowOf(m.host, /Pick a name/).querySelector("a") === null);
  });

  it("opens the thread only when the named wolf's thread is known and open", async () => {
    const f = fake([
      approval("apr-1", "archive", 1, { wolf: "alpha", threadId: "child", hostThreadId: "open" }),
      approval("apr-2", "archive", 2, { wolf: "alpha", threadId: "shut" }),
      approval("apr-3", "archive", 3, { wolf: "beta", threadId: "open" }),
    ]);
    const thread = (id: string, over: object = {}) => ({ id, wolf: "alpha", kind: "feature", title: id, ...over });
    f.api.threads.list = async () => ({ items: [thread("open"), thread("shut", { closed: true })] as never, next: null });
    const m = await mount(f.api);
    await act(async () => void (await tick()));
    const links = rows(m.host).map((r) => r.querySelector("[data-answer] a")!.getAttribute("href"));
    assert.equal(rows(m.host)[0]!.querySelector('[data-testid="request-title"]')!.closest("a")!.getAttribute("href"), "#/work?id=work-demo-abc1234");
    assert.deepEqual(links, ["#/threads?id=open", "#/work?id=work-demo-abc1234", "#/work?id=work-demo-abc1234"]);
  });

  it("an answered row says what happened and stays after the hub drops it; Reject asks first", async () => {
    const requests = [request("apr-1", "archive")];
    const f = fake([approval("apr-1", "archive", 1), approval("apr-2", "graduate", 2)], requests);
    const m = await mount(f.api);
    requests.length = 0;
    await press(button(rowOf(m.host, /apr-1/), /^Approve$/)!);
    await press(button(rowOf(m.host, /apr-2/), /^Reject$/)!);
    assert.deepEqual(f.calls, [["approve", "apr-1"]]);
    await new Promise((r) => setTimeout(r, 500));
    await press(button(rowOf(m.host, /apr-2/), /^Confirm reject$/)!);
    assert.deepEqual(f.calls[1], ["reject", "apr-2"]);
    f.state.items = [];
    await act(async () => {
      m.hub.emit("needs-you", "needs-you.changed");
      await tick();
    });
    assert.deepEqual(
      rows(m.host).map((r) => r.querySelector('[data-testid="row-outcome"]')?.textContent),
      ["Approved", "Rejected"],
    );
    assert.match(text(rowOf(m.host, /apr-1/)), /alpha ·/);
    await act(async () => void (await new Promise((r) => setTimeout(r, 4300))));
    assert.match(text(m.host), /Nothing is waiting for you/);
  });

  it("answering keeps the link and the buttons where they were, out of reach under the outcome", async () => {
    const f = fake([approval("apr-1", "archive", 1), item("loop:work-demo-loop", "loop", 2, "Nightly: failed", { workId: "work-demo-loop" })]);
    const m = await mount(f.api);
    for (const [row, name] of [
      [rows(m.host)[0]!, /^Approve$/],
      [rows(m.host)[1]!, /^Clear$/],
    ] as const) {
      const link = row.querySelector("[data-answer] a")!;
      const [area, next] = [link.parentElement!, link.nextElementSibling];
      const pressed = button(row, name)!;
      await press(pressed);
      assert.ok(row.querySelector('[data-testid="row-outcome"]'));
      assert.ok(link.parentElement === area && link.nextElementSibling === next);
      assert.ok(pressed.isConnected);
      assert.ok(pressed.closest("[inert]")?.classList.contains("invisible"));
    }
  });

  it("a refused answer brings the buttons back with the reason", async () => {
    const f = fake([approval("apr-1", "archive", 1)]);
    f.state.approveError = new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
    const m = await mount(f.api);
    await press(button(m.host, /^Approve$/)!);
    assert.match(text(m.host.querySelector('[role="alert"]')!), /owner only/);
    assert.equal(button(m.host, /^Approve$/)!.disabled, false);
  });

  it("a conflict on a request that is no longer pending reads as already settled", async () => {
    const f = fake([approval("apr-1", "archive", 1)]);
    f.state.approveError = new V1ClientError("conflict", "request is not pending", undefined, undefined, 409);
    const m = await mount(f.api);
    await press(button(m.host, /^Approve$/)!);
    assert.match(text(m.host), /Already settled/);
  });

  it("batch approves the ticked requests only, with the number on the button; tool calls and new rows are left out", async () => {
    const f = fake([approval("apr-1", "archive", 1), approval("apr-2", "graduate", 2), approval("ask-1", "tool_call", 3, { workId: undefined })]);
    const m = await mount(f.api);
    const all = m.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await press(all);
    f.state.items = [...f.state.items, approval("apr-4", "archive", 4)];
    await act(async () => {
      m.hub.emit("needs-you", "needs-you.changed");
      await tick();
    });
    await press(button(m.host, /^Approve 2$/)!);
    assert.deepEqual(f.calls, [
      [
        "many",
        [
          { id: "apr-1", action: "approve" },
          { id: "apr-2", action: "approve" },
        ],
      ],
    ]);
    assert.equal(rows(m.host).filter((r) => /Approved/.test(text(r))).length, 2);
  });

  it("keeps the select line's room when nothing can be selected, so the first request does not push rows down", async () => {
    const f = fake([item("loop:work-demo-loop", "loop", 1, "Nightly: failed", { workId: "work-demo-loop" })]);
    const m = await mount(f.api);
    const line = () => m.host.querySelector('[data-testid="needs-you-select"]')!;
    assert.match(line().className, /invisible/);
    f.state.items = [...f.state.items, approval("apr-2", "archive", 2)];
    await act(async () => {
      m.hub.emit("needs-you", "needs-you.changed");
      await tick();
    });
    assert.doesNotMatch(line().className, /invisible/);
  });

  it("adds a late older row at the end while the pointer is on the list or a touch is recent, then sorts it", async () => {
    const f = fake([approval("apr-2", "archive", 2)]);
    const m = await mount(f.api);
    const list = m.host.querySelector('ul[aria-label="Needs you"]')!;
    const point = (type: string, pointerType: string) =>
      act(async () => {
        const e = new window.Event(type, { bubbles: true });
        Object.assign(e, { pointerType });
        list.dispatchEvent(e);
      });
    const arrive = (n: number) =>
      act(async () => {
        f.state.items = [approval(`apr-${n}`, "archive", n), ...f.state.items];
        m.hub.emit("needs-you", "needs-you.changed");
        await tick();
      });
    const shown = () => rows(m.host).map((r) => /apr-\d/.exec(text(r))![0]);
    await point("pointerover", "mouse");
    await arrive(1);
    assert.deepEqual(shown(), ["apr-2", "apr-1"]);
    await point("pointerout", "mouse");
    assert.deepEqual(shown(), ["apr-1", "apr-2"]);
    await point("pointerdown", "touch");
    await arrive(0);
    assert.deepEqual(shown(), ["apr-1", "apr-2", "apr-0"]);
    await act(async () => void (await new Promise((r) => setTimeout(r, 4300))));
    assert.deepEqual(shown(), ["apr-0", "apr-1", "apr-2"]);
  });

  it("keeps the ticks of rows a batch did not decide, whether one row or the whole call failed", async () => {
    const f = fake([approval("apr-1", "archive", 1), approval("apr-2", "archive", 2)]);
    f.api.work.decideRequests = async () => {
      throw new V1ClientError("unavailable", "hub down", undefined, undefined, 503);
    };
    const m = await mount(f.api);
    await press(m.host.querySelector('input[type="checkbox"]')!);
    await press(button(m.host, /^Approve 2$/)!);
    assert.ok(button(m.host, /^Approve 2$/));
    f.api.work.decideRequests = async () => ({
      results: [
        { id: "apr-1", ok: true },
        { id: "apr-2", ok: false, error: { message: "no" } },
      ] as never,
    });
    await press(button(m.host, /^Approve 2$/)!);
    assert.ok(button(m.host, /^Approve 1$/));
  });

  it("clears a loop entry", async () => {
    const f = fake([item("loop:work-demo-loop", "loop", 1, "Nightly: failed", { workId: "work-demo-loop" })]);
    const m = await mount(f.api);
    await press(button(m.host, /^Clear$/)!);
    assert.deepEqual(f.calls, [["clear", "work-demo-loop"]]);
    assert.match(text(m.host), /Cleared/);
  });

  it("marks only an unanswering wolf that is shown offline; what the hub settles alone stays clickable", async () => {
    const f = fake(
      [
        approval("apr-1", "archive", 1, { wolf: "gone" }),
        approval("apr-2", "archive", 2, { wolf: "slow" }),
        approval("apr-3", "archive", 3),
        item("loop:work-demo-loop", "loop", 4, "Nightly: failed", { workId: "work-demo-loop", wolf: "gone" }),
        approval("ask-1", "tool_call", 5, { wolf: "gone", workId: undefined }),
        item("card:gone:t:c", "card", 6, "Which colour?", { wolf: "gone", threadId: "gone/t", callId: "c" }),
      ],
      [request("apr-3", "archive", { requestedBy: { wolf: "gone" } })],
    );
    f.state.stale = ["gone", "slow"];
    f.state.wolves = [
      { name: "gone", state: "offline" },
      { name: "slow", state: "online" },
    ];
    const m = await mount(f.api);
    await act(async () => void (await tick()));
    assert.deepEqual(
      rows(m.host).map((r) => /computer offline/.test(text(r))),
      [true, false, true, true, true, true],
    );
    assert.equal(button(m.host, /^Answer$/)?.disabled, true, "also when the thread list no longer has its thread");
    for (const name of [/^Approve$/, /^Clear$/, /^Allow once$/]) assert.equal(button(m.host, name)!.disabled, false);
  });

  it("loads the next page on request", async () => {
    const f = fake([approval("apr-1", "archive", 1)]);
    f.state.next = "p2";
    const m = await mount(f.api);
    assert.match(text(m.host), /Select shown/);
    await press(button(m.host, /^Load more$/)!);
    await act(async () => void (await tick()));
    assert.match(text(m.host), /On page two/);
    assert.equal(rows(m.host).length, 2);
  });

  it("shows the hub's failure with a retry", async () => {
    const f = fake([]);
    f.api.needsYou.list = async () => {
      throw new V1ClientError("unavailable", "hub down", undefined, undefined, 503);
    };
    const m = await mount(f.api);
    assert.ok(button(m.host, /^Retry$/));
    assert.doesNotMatch(text(m.host), /Nothing is waiting/);
  });
});
