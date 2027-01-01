import { button, mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { PendingCard } from "@wolfpack/protocol";

const { ToolAskPanel } = await import("./tool-ask-panel.tsx");
const { useOwnerRows } = await import("../chat-bar/rows/owner-rows.tsx");
const { QueuedStack } = await import("../chat-bar/queued-stack.tsx");

const action = (over: Record<string, unknown> = {}) => ({
  wolf: "alpha",
  connectionId: "cn-1",
  service: "other",
  origin: "https://tools.example.com",
  tool: "send_message",
  definitionHash: "sha256:0000000000000000",
  credentialGeneration: "1",
  argsJson: '{"text":"hello"}',
  summary: "Send a message",
  emailGuests: false,
  ...over,
});
const ask = (over: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) => ({
  id: "ask-1",
  action: action(over),
  digest: "0".repeat(64),
  state: "pending",
  filedAt: "2026-12-30T09:00:00.000Z",
  expiresAt: "2026-12-31T09:00:00.000Z",
  ...rest,
});

function hub(record: ReturnType<typeof ask>, approve?: () => Promise<unknown>, connection?: { name: string; sameName?: boolean }, helperUser?: string) {
  const state = { record, approvals: 0, approved: [] as string[], declined: [] as string[], reads: 0 };
  const work = {
    getRequest: async () => (state.reads++, { request: { kind: "tool_call", ask: state.record, connection, helperUser } }),
    approveRequest: async (a: { path: { rid: string } }) => {
      state.approved.push(a.path.rid);
      state.approvals++;
      if (approve) return approve();
      state.record = { ...state.record, state: "approved" };
      return {};
    },
    rejectRequest: async (a: { path: { rid: string } }) => {
      state.declined.push(a.path.rid);
      state.record = { ...state.record, state: "declined" };
      return {};
    },
  };
  return { state, api: { work } };
}
const panel = (h: ReturnType<typeof hub>) => mountView(<ToolAskPanel askId="ask-1" />, { hash: "#/", api: h.api });
const args = (host: Element) => host.querySelector('[data-testid="tool-args"]')!.textContent!;
let now = 10_000;
let shift = 0;
let frameId = 0;
const frames = new Map<number, () => void>();
Object.assign(globalThis, {
  innerWidth: 1024,
  innerHeight: 768,
  requestAnimationFrame: (fn: () => void) => (frames.set(++frameId, fn), frameId),
  cancelAnimationFrame: (h: number) => void frames.delete(h),
});
const proto = (window as unknown as { HTMLElement: { prototype: HTMLElement } }).HTMLElement.prototype;
proto.getBoundingClientRect = function (this: HTMLElement) {
  const cards = [...document.querySelectorAll('[data-testid="tool-ask"]')];
  const top = shift + 200 * cards.indexOf(this.closest('[data-testid="tool-ask"]')!);
  return { top, left: /^Don/.test(this.textContent!) ? 120 : 0, width: 100, height: 44 } as DOMRect;
};
let covered: (x: number) => boolean = () => false;
document.elementFromPoint = (x, y) =>
  covered(x)
    ? document.body
    : ([...document.querySelectorAll("button")].find((b) => {
        const r = b.getBoundingClientRect();
        return x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height;
      }) ?? null);
const run = (ms: number) => {
  for (let t = 0; t < ms; t += 50) {
    now += 50;
    const due = [...frames.values()];
    frames.clear();
    act(() => due.forEach((f) => f()));
  }
};
const click = async (el: Element | undefined, init: Record<string, unknown> = { detail: 1 }) => {
  const e = new (window as unknown as { Event: typeof Event }).Event("click", { bubbles: true });
  for (const [key, value] of Object.entries(init)) Object.defineProperty(e, key, { value });
  await act(async () => {
    el!.dispatchEvent(e);
    await tick();
  });
};
const change = async (apply: () => void) => {
  await act(async () => apply());
  await act(async () => {
    await tick();
  });
};
const press = async (...els: (Element | undefined)[]) => {
  run(1000);
  await act(async () => {
    for (const el of els) (el as HTMLButtonElement).click();
    await tick();
  });
};

let focused: unknown = null;
proto.focus = function (this: HTMLElement) {
  focused = this;
};
Object.defineProperty(document, "activeElement", { configurable: true, get: () => focused });

function Rows({ cards }: { cards: unknown[] }) {
  const r = useOwnerRows({ pending: cards as PendingCard[] }, "alpha:home", { answerHandoff: async () => {}, reload: async () => {} });
  return (
    <>
      <p data-testid="left">{r.cards.pending.length}</p>
      <QueuedStack rows={[]} lead={r.lead} />
    </>
  );
}
const row = { callId: "c1", card: { tool: "service_call", fields: [], meta: { row: "tool-ask", askId: "ask-1", args: "from the card" } } };

beforeEach(() => {
  now = 10_000;
  shift = 0;
  covered = () => false;
  mock.method(performance, "now", () => now);
});
afterEach(() => {
  unmountView();
  mock.restoreAll();
  frames.clear();
  focused = null;
});

describe("a waiting tool call", () => {
  it("says which connection the call goes to: its name, with the id when the name is shared, else the id", async () => {
    const shown = async (connection?: { name: string; sameName?: boolean }) => {
      unmountView();
      const { host } = await panel(hub(ask(), undefined, connection));
      return host.querySelector('[data-testid="tool-connection"]')?.textContent;
    };
    assert.equal(await shown({ name: "Acme work" }), "Acme work");
    assert.equal(await shown({ name: "Acme\u202E", sameName: true }), "Acme\\u{202E} cn-1");
    assert.equal(await shown(), "cn-1");
  });

  it("for a call from the locked helper, names the Linux user instead of the wolf and speaks of the computer", async () => {
    const shown = async (state: string) => {
      unmountView();
      const { host } = await panel(hub(ask({}, { state }), undefined, undefined, "builder"));
      return text(host);
    };
    const approved = await shown("approved");
    assert.match(approved, /From Linux user builder\. Wolves on that user share this connection\./);
    assert.doesNotMatch(approved, /Wolfalpha/);
    assert.doesNotMatch(document.querySelector('[data-testid="tool-ask"] dl')!.textContent!, /Linux user/);
    assert.match(approved, /Allowed\. Waiting for the computer to run it\./);
    assert.match(await shown("void"), /Cancelled\. Nothing was sent\./);
  });

  it("words the computer's reason codes and leaves out those that add nothing", async () => {
    const shown = async (state: string, reason: string) => {
      unmountView();
      const { host } = await panel(hub(ask({}, { state, reason }), undefined, undefined, "builder"));
      return host.querySelector('[role="status"]')!.textContent;
    };
    assert.equal(await shown("void", "changed"), "Cancelled. Nothing was sent. Reason: the connection or its rules changed");
    assert.equal(await shown("not_sent", "definition-changed"), "Not sent. Reason: the tool's definition changed");
    assert.equal(await shown("not_sent", "not-sent"), "Not sent.");
    assert.equal(await shown("unknown", "unsure"), "It may or may not have gone out. Check the service first.");
    assert.equal(await shown("void", "no such ask"), "Cancelled. Nothing was sent.");
    assert.equal(await shown("unknown", "wrong-version"), "It may or may not have gone out. Check the service first.");
  });

  it("spells out invisible and reordering characters in keys, values and the summary, and says to look closely", async () => {
    const argsJson = JSON.stringify({ "to\u200b": "a\u202Eb\u00a0c\u2028d\ne", "<b>": "[x](https://example.com)", lit: "\\u{202E}" });
    const { host } = await panel(hub(ask({ argsJson, summary: "Send\u2066 it" })));
    assert.ok(args(host).includes('"to\\u{200B}": "a\\u{202E}b\\u{A0}c\\u{2028}d\\u{A}e"'), args(host));
    assert.ok(args(host).includes('"<b>": "[x](https://example.com)"'), args(host));
    assert.ok(args(host).includes('"lit": "\\\\u{202E}"'), args(host));
    assert.match(text(host), /Send\\u\{2066\} it/);
    assert.equal(/[\u200b\u202e\u2066\u00a0\u2028]/.test(host.textContent!), false);
    assert.equal(Boolean(host.querySelector('[data-testid="tool-args"] a, [data-testid="tool-args"] b')), false);
    assert.match(text(host), /Look closely/);
  });

  it("shows every line of a long summary as its own line, with every guest, both times and nothing cut", async () => {
    const guests = Array.from({ length: 50 }, (_, i) => `guest${i}@example.com`).join(", ");
    const summary = `Change an event.\nGuests already on it: 50, from Google: ${guests}\nIts start (text from Google): "2027-01-05T10:00:00Z\u202E"\nNew start: "2027-01-06T10:00:00Z"`;
    const { host } = await panel(hub(ask({ summary })));
    const shown = host.querySelector("#tool-ask-ask-1-summary, [id$=-summary]")!.textContent!;
    assert.equal(shown, summary.replace("\u202E", "\\u{202E}"));
  });

  it("adds no backslashes to Google's text, which arrives escaped, and still spells out hidden characters", async () => {
    const summary = 'Its title (text from Google): "say \\"hi\\" C:\\\\tmp\\u{a}next"\nNote: \u202E';
    const { host } = await panel(hub(ask({ service: "google", origin: "https://calendar.googleapis.com", summary })));
    assert.equal(host.querySelector("[id$=-summary]")!.textContent, summary.replace("\u202E", "\\u{202E}"));
  });

  it("shows a 20,000 character summary to its last character, on the card too", async () => {
    const summary = `${"x".repeat(99)}\n`.repeat(200).slice(0, 19_997) + "END";
    for (const compact of [false, true]) {
      unmountView();
      const h = hub(ask({ summary }));
      const { host } = await mountView(<ToolAskPanel askId="ask-1" compact={compact} />, { hash: "#/", api: h.api });
      assert.equal(host.querySelector("[id$=-summary]")!.textContent, summary);
    }
  });

  it("shows numbers as written, apart from strings", async () => {
    const { host } = await panel(hub(ask({ argsJson: '{"a":12345678901234567890,"b":"12345678901234567890","c":1.0e400,"d":[]}' })));
    assert.equal(args(host), '{\n  "a": 12345678901234567890,\n  "b": "12345678901234567890",\n  "c": 1.0e400,\n  "d": []\n}');
    assert.doesNotMatch(text(host), /Look closely/);
  });

  it("says who gets emailed and what must be unchanged, naming Google only for Google", async () => {
    const extra = { emailGuests: true, precondition: { eventId: "evt-9", etag: '"3"' } };
    const other = await panel(hub(ask(extra)));
    assert.match(text(other.host), /The service will email the guests\./);
    assert.match(text(other.host), /Runs only if the event evt-9 has not changed/);
    unmountView();
    const google = await panel(hub(ask({ ...extra, origin: "https://calendar.googleapis.com" })));
    assert.match(text(google.host), /Google will email the guests\./);
  });

  it("offers no Allow when the arguments are hidden on this device", async () => {
    const record = ask();
    const { argsJson: _j, summary: _s, ...shown } = record.action;
    const { host } = await panel(hub({ ...record, action: { ...shown, argsHidden: true } as never }));
    assert.match(text(host), /hidden on this device/);
    assert.equal(Boolean(button(host, /^Allow once$/)), false);
  });

  it("decides once on a double click, then says it is allowed and offers nothing more", async () => {
    const h = hub(ask());
    const { host } = await panel(h);
    const allow = button(host, /^Allow once$/);
    await press(allow, allow);
    assert.deepEqual(h.state.approved, ["ask-1"]);
    assert.match(text(host), /Allowed once\. Waiting for the wolf to send it\./);
    assert.equal(Boolean(host.querySelector("button")), false);
  });

  it("shows the hub's refusal and reads the call again", async () => {
    const h = hub(ask(), async () => {
      h.state.record = ask({}, { state: "void", reason: "the tool changed" });
      throw Object.assign(new Error("the request is void"), { code: "conflict" });
    });
    const { host } = await panel(h);
    await press(button(host, /^Allow once$/));
    assert.match(host.querySelector('[role="alert"]')!.textContent!, /the request is void/);
    assert.match(text(host), /Cancelled\. Nothing was sent\. Reason: the tool changed/);
    assert.equal(Boolean(button(host, /^Allow once$/)), false);
  });

  it("warns that an unknown outcome may have gone out, with no retry", async () => {
    const { host } = await panel(hub(ask({}, { state: "unknown" })));
    assert.match(text(host), /It may or may not have gone out\. Check the service first\./);
    assert.equal(Boolean(host.querySelector("button")), false);
  });

  it("draws a chat row from the ask id alone, with the hub's arguments", async () => {
    const { host } = await mountView(<Rows cards={[row]} />, { hash: "#/", api: hub(ask()).api });
    assert.equal(host.querySelector('[data-testid="left"]')!.textContent, "0");
    assert.equal(args(host), '{\n  "text": "hello"\n}');
    assert.ok(Boolean(button(host, /^Allow once$/)));
    assert.doesNotMatch(text(host), /from the card/);
  });

  it("offers Review, not Allow once, in the chat for long arguments and allows from the full view", async () => {
    const long = "x".repeat(700);
    const h = hub(ask({ argsJson: JSON.stringify({ text: long }) }));
    const { host } = await mountView(<Rows cards={[row]} />, { hash: "#/", api: h.api });
    assert.equal(Boolean(button(host, /^Allow once$/)), false);
    assert.equal(Boolean(host.querySelector('[data-testid="tool-args"]')), false);
    await press(button(host, /^Review$/));
    const full = document.querySelector('[role="dialog"]')!;
    assert.ok(args(full).includes(long));
    await press(button(full, /^Allow once$/));
    assert.equal(h.state.approvals, 1);
  });

  it("declines that one call, moves focus to the outcome and offers nothing more", async () => {
    const h = hub(ask());
    const { host } = await panel(h);
    await press(button(host, /^Don't allow$/));
    assert.deepEqual([h.state.declined, h.state.approved], [["ask-1"], []]);
    assert.match(text(host), /Not allowed\. Nothing was sent\./);
    assert.ok(focused === host.querySelector('[role="status"]'), "focus is on the status line");
    assert.equal(Boolean(host.querySelector("button")), false);
  });

  it("keeps focus on the outcome after Review, Allow once and closing the full view", async () => {
    const h = hub(ask({ argsJson: JSON.stringify({ text: "x".repeat(700) }) }));
    const { host } = await mountView(<ToolAskPanel askId="ask-1" compact />, { hash: "#/", api: h.api });
    await press(button(host, /^Review$/));
    const full = document.querySelector('[role="dialog"]')!;
    await press(button(full, /^Allow once$/));
    assert.ok(focused === full.querySelector('[role="status"]'), "focus is on the status line");
    await press(full.querySelector('[aria-label="Close"]')!);
    assert.ok(focused === host.querySelector('[role="status"]'), "focus is on the status line");
  });

  it("describes each decision button by the tool and summary", async () => {
    const { host } = await panel(hub(ask()));
    for (const label of [/^Allow once$/, /^Don't allow$/]) {
      const ids = button(host, label)!.getAttribute("aria-describedby")!.split(" ");
      assert.deepEqual(
        ids.map((i) => [...host.querySelectorAll("[id]")].find((el) => el.id === i)?.textContent),
        ["send_message", "Send a message"],
      );
    }
  });

  it("shows 600 characters of arguments in the chat and asks for a review at 601", async () => {
    const sized = (n: number) => `{"t":"${"x".repeat(n - 8)}"}`;
    const chat = async (n: number) => (await mountView(<ToolAskPanel askId="ask-1" compact />, { hash: "#/", api: hub(ask({ argsJson: sized(n) })).api })).host;
    const at = await chat(600);
    assert.ok(Boolean(button(at, /^Allow once$/)));
    unmountView();
    const over = await chat(601);
    assert.ok(Boolean(button(over, /^Review$/)));
    assert.equal(Boolean(button(over, /^Allow once$/)), false);
  });

  for (const state of ["approved", "sending"]) {
    it(`reads the call again while it is ${state}`, async (t) => {
      t.mock.timers.enable({ apis: ["setInterval"] });
      const h = hub(ask({}, { state }));
      const { host } = await panel(h);
      h.state.record = ask({}, { state: "done" });
      await act(async () => {
        t.mock.timers.tick(5000);
        await tick();
      });
      assert.match(text(host), /Done\. It was sent/);
    });
  }

  it("doubles a literal backslash in the summary, event id and reason, so it cannot pass for an escape", async () => {
    const spoof = "\\u{202E}";
    const record = ask({ summary: `s ${spoof}`, precondition: { eventId: `e ${spoof}`, etag: '"1"' } }, { state: "void", reason: `r ${spoof}` });
    const { host } = await panel(hub(record));
    for (const lead of ["s", "event e", "r"]) assert.ok(text(host).includes(`${lead} \\\\u{202E}`), text(host));
  });

  it("says to look closely for odd characters in the event id, wolf or address", async () => {
    for (const over of [{ precondition: { eventId: "еvt", etag: '"1"' } }, { wolf: "аlpha" }, { origin: "https://xn--tls-qdd.example.com" }]) {
      const { host } = await panel(hub(ask(over)));
      assert.match(text(host), /Look closely/);
      unmountView();
    }
  });

  it("does not call a user-content google.com host Google", async () => {
    const { host } = await panel(hub(ask({ emailGuests: true, origin: "https://script.google.com" })));
    assert.match(text(host), /The service will email the guests\./);
  });
});

const rowOf = (askId: string) => ({ callId: `c-${askId}`, card: { tool: "service_call", fields: [], meta: { row: "tool-ask", askId } } });
function twoAsks() {
  const approved: string[] = [];
  const work = {
    getRequest: async (a: { path: { rid: string } }) => ({ request: { kind: "tool_call", ask: ask({}, { id: a.path.rid }) } }),
    approveRequest: async (a: { path: { rid: string } }) => (approved.push(a.path.rid), {}),
    rejectRequest: async () => ({}),
  };
  return { approved, api: { work } };
}
let show: (ids: string[]) => Promise<void>;
function List({ first }: { first: string[] }) {
  const [ids, set] = React.useState(first);
  show = async (next) => {
    await change(() => set(next));
  };
  return <Rows cards={ids.map(rowOf)} />;
}
const list = async (...ids: string[]) => {
  const h = twoAsks();
  const { host } = await mountView(<List first={ids} />, { hash: "#/", api: h.api });
  const allows = () => [...host.querySelectorAll("button")].filter((b) => b.textContent === "Allow once");
  return { approved: h.approved, host, allows };
};
const MOVED = /This card just moved\. Check it, then press again\./;

describe("a decision button that moved", () => {
  it("decides nothing when a card loads above during the click, then only the card under a later click", async () => {
    const l = await list("ask-1");
    run(1500);
    const aimed = l.allows()[0]!.getBoundingClientRect().top;
    await show(["ask-2", "ask-1"]);
    run(50);
    const under = () => l.allows().find((b) => b.getBoundingClientRect().top === aimed);
    await click(under());
    await click(l.allows()[1]);
    assert.deepEqual(l.approved, []);
    assert.match(text(l.host), MOVED);
    run(1000);
    await click(under());
    assert.deepEqual(l.approved, ["ask-2"]);
  });

  it("decides nothing just after a card above was removed", async () => {
    const l = await list("ask-2", "ask-1");
    run(1500);
    await show(["ask-1"]);
    run(50);
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, []);
    run(1000);
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, ["ask-1"]);
  });

  it("ignores a new card for its first second", async () => {
    const l = await list("ask-1");
    run(950);
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, []);
    run(1000);
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, ["ask-1"]);
  });

  for (const [what, disturb] of [
    ["a move no frame has seen", () => void (shift += 40)],
    ["a pause with no frames", () => void (now += 2000)],
    [
      "slow drift",
      () => {
        for (let i = 0; i < 10; i++) {
          shift += 1;
          run(50);
        }
      },
    ],
  ] as const) {
    it(`refuses a click after ${what}`, async () => {
      const l = await list("ask-1");
      run(1500);
      disturb();
      await click(l.allows()[0]);
      assert.deepEqual(l.approved, []);
      assert.match(text(l.host), MOVED);
    });
  }

  it("refuses a click made before the button had been still for a second, however late it is handled", async () => {
    const l = await list("ask-1");
    run(1500);
    await click(l.allows()[0], { detail: 1, timeStamp: now - 1000 });
    assert.deepEqual(l.approved, []);
  });

  it("holds a touch tap to the same rule", async () => {
    const l = await list("ask-1");
    await click(l.allows()[0], { detail: 0, pointerType: "touch" });
    assert.deepEqual(l.approved, []);
    run(1000);
    await click(l.allows()[0], { detail: 0, pointerType: "touch" });
    assert.deepEqual(l.approved, ["ask-1"]);
  });

  it("holds Don't allow to the same rule", async () => {
    const h = hub(ask());
    const { host } = await panel(h);
    run(950);
    await click(button(host, /^Don't allow$/));
    assert.deepEqual(h.state.declined, []);
    run(1000);
    await click(button(host, /^Don't allow$/));
    assert.deepEqual([h.state.declined, h.state.approved], [["ask-1"], []]);
  });

  it("does not hit-test an off-screen button, and restarts the time when it scrolls into view", async () => {
    shift = 2000;
    const l = await list("ask-1");
    const hitTest = mock.method(document, "elementFromPoint");
    run(1500);
    assert.equal(hitTest.mock.callCount(), 0);
    shift = 0;
    run(50);
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, []);
    run(1000);
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, ["ask-1"]);
  });

  it("decides nothing just after a cover over the button goes away", async () => {
    const l = await list("ask-1");
    covered = () => true;
    run(1500);
    covered = () => false;
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, []);
    assert.match(text(l.host), MOVED);
    run(1000);
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, ["ask-1"]);
  });

  it("lets a button that stays half covered decide once it is still", async () => {
    const l = await list("ask-1");
    covered = (x) => x < 50;
    run(1500);
    await click(l.allows()[0]);
    assert.deepEqual(l.approved, ["ask-1"]);
  });

  it("lets the keyboard decide the focused card at once, wherever it has moved", async () => {
    const l = await list("ask-1");
    const held = l.allows()[0]!;
    await show(["ask-2", "ask-1"]);
    assert.ok(l.allows()[1] === held, "the focused button still belongs to its card");
    await click(held, { detail: 0 });
    assert.deepEqual(l.approved, ["ask-1"]);
  });

  it("keeps no button, open review or wait of the previous call when the ask id changes", async () => {
    let swap!: () => void;
    function Swap() {
      const [id, set] = React.useState("ask-1");
      swap = () => set("ask-2");
      return <ToolAskPanel askId={id} compact />;
    }
    const h = twoAsks();
    const long = ask({ argsJson: JSON.stringify({ text: "x".repeat(700) }) });
    h.api.work.getRequest = async (a) => ({ request: { kind: "tool_call", ask: { ...long, id: a.path.rid } } });
    const { host } = await mountView(<Swap />, { hash: "#/", api: h.api });
    run(1500);
    const before = button(host, /^Don't allow$/);
    await click(button(host, /^Review$/));
    assert.ok(Boolean(document.querySelector('[role="dialog"]')));
    await change(swap);
    assert.equal(Boolean(document.querySelector('[role="dialog"]')), false);
    assert.equal(button(host, /^Don't allow$/) === before, false);
  });

  it("stops watching once the card is decided or gone", async () => {
    const h = hub(ask());
    const { host } = await panel(h);
    assert.ok(frames.size > 0);
    await press(button(host, /^Allow once$/));
    assert.equal(frames.size, 0);
    unmountView();
    await panel(hub(ask()));
    assert.ok(frames.size > 0);
    unmountView();
    assert.equal(frames.size, 0);
  });
});
