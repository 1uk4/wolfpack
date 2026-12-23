/** Seam: src/systems/thread/views/ask/AskSheet over a fake client.api.threads: Next / Submit / Send anyway through the real hooks (TH-11.10, .14, .15). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
(dom.document as unknown as Record<string, unknown>).oninput = null;
Object.assign(globalThis, {
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
  cancelAnimationFrame: (n: ReturnType<typeof setTimeout>) => clearTimeout(n),
});
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node", "HTMLInputElement", "HTMLTextAreaElement"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { V1ClientError } = await import("@wolfpack/client");
const { AskSheet } = await import("../../systems/thread/views/ask/ask-sheet.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../query/query-client.ts");
const { RuntimeContext } = await import("../app/app.tsx");
const { getAskDock } = await import("./ask-note.ts");

let root: Root | null = null;
let qc: ReturnType<typeof createQueryClient> | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  qc?.clear();
  root = null;
  document.body.innerHTML = "";
});

const card = {
  tool: "ask",
  paged: true,
  fields: [
    { id: "a", kind: "free-text", label: "Name?" },
    { id: "b", kind: "free-text", label: "Why?" },
  ],
  steps: [{ fields: ["a"] }, { fields: ["b"] }],
};
const pending = { callId: "c1", threadId: "t", raisedAt: "2026-12-03T09:00:00.000Z", card } as never;

interface Calls {
  save: unknown[];
  submit: unknown[];
  bind: unknown[];
  skip: unknown[];
}
async function show(
  opts: {
    bare?: boolean;
    save?: () => Promise<unknown>;
    submit?: () => Promise<unknown>;
    card?: unknown;
    onSkip?: () => void;
    kept?: unknown;
    onKeep?: (k: unknown) => void;
    dictationEnv?: unknown;
    connection?: string;
    callId?: string;
    skipForeign?: boolean;
    onCollapse?: (note: string) => void;
  } = {},
): Promise<{ host: HTMLElement; calls: Calls; rerender(pageIndex: number): Promise<void> }> {
  const calls: Calls = { save: [], submit: [], bind: [], skip: [] };
  const shown = opts.card
    ? ({ callId: (opts as { demo?: boolean }).demo ? "demo-ask" : "c1", threadId: "t", raisedAt: "2026-12-03T09:00:00.000Z", card: opts.card } as never)
    : pending;
  const threads = {
    saveCardPage: async (a: unknown) => {
      calls.save.push(a);
      return opts.save ? opts.save() : {};
    },
    submitCard: async (a: unknown) => {
      calls.submit.push(a);
      return opts.submit ? opts.submit() : {};
    },
    putCardNote: async () => ({}),
    skipCard: async (a: unknown) => {
      calls.skip.push(a);
      return {};
    },
    bindCardText: async (a: unknown) => {
      calls.bind.push(a);
      return {};
    },
    getCard: async () => pending,
  };
  const rt = {
    client: { api: { threads }, prefs: { read: async () => ({ value: [] }) } },
    ...(opts.connection ? { connection: { subscribe: () => () => {}, get: () => ({ status: opts.connection }) } } : {}),
  } as never;
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <RuntimeContext.Provider value={rt}>
        <QueryClientProvider client={(qc = createQueryClient())}>
          <AskSheet
            threadId="t"
            pending={shown}
            {...(opts.bare ? { bare: true } : {})}
            {...(opts.onSkip ? { onSkip: opts.onSkip } : {})}
            {...(opts.kept ? { kept: opts.kept as never } : {})}
            {...(opts.onCollapse ? { onCollapse: opts.onCollapse } : {})}
            {...(opts.skipForeign ? { skipForeign: true } : {})}
            {...(opts.dictationEnv ? { dictationEnv: opts.dictationEnv as never } : {})}
            {...(opts.onKeep ? { onKeep: opts.onKeep as never } : {})}
          />
        </QueryClientProvider>
      </RuntimeContext.Provider>,
    ),
  );
  const rerender = (pageIndex: number) =>
    act(async () =>
      root!.render(
        <RuntimeContext.Provider value={rt}>
          <QueryClientProvider client={qc!}>
            <AskSheet threadId="t" pending={{ ...(shown as object), pageIndex } as never} />
          </QueryClientProvider>
        </RuntimeContext.Provider>,
      ),
    );
  return { host, calls, rerender };
}
const type = (el: Element, text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set;
    set?.call(el, text);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
const button = (host: HTMLElement, name: RegExp) =>
  [...host.querySelectorAll("button")].find((b) => name.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))!;
const NOTE = "textarea[aria-label^='Add a note']";
/** The free-text question is a tap-to-answer preview; tapping docks the bar's composer into it, and what the composer writes there is the answer. */
const answer = async (host: HTMLElement, text: string) => {
  await act(async () => void (host.querySelector("[data-testid=ask-free]") as HTMLElement).click());
  await act(async () => getAskDock("t", "c1")!.onText(text));
};
const shownQid = (host: HTMLElement) => host.querySelector("[data-testid=ask-question]")!.getAttribute("data-qid");
const press = (host: HTMLElement, name: RegExp) =>
  act(async () => {
    button(host, name).click();
  });

describe("ask-sheet", () => {
  it("Submit on the last page posts once even when pressed twice, with the page's answers", async () => {
    let release: () => void = () => {};
    const { host, calls } = await show({
      submit: () =>
        new Promise((r) => {
          release = () => r({});
        }),
    });
    await answer(host, "Ada");
    await press(host, /^Next$/);
    await answer(host, "because");
    await act(async () => {
      button(host, /^Submit$/).click();
      button(host, /^Submit$/).click();
    });
    assert.equal(calls.submit.length, 1);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    }); // the mutation state settles on the next tick
    const sub = button(host, /^Submit$/) as HTMLButtonElement;
    assert.equal(sub.disabled, true);
    assert.equal(sub.querySelector("[data-testid=busy-spinner]") !== null, true);
    await act(async () => release());
  });

  it("Submit re-enables without a spinner when the send fails, and shows the error", async () => {
    const { host } = await show({
      submit: async () => {
        throw new V1ClientError("server_error", "alpha failed", undefined, undefined, 500);
      },
    });
    await answer(host, "Ada");
    await press(host, /^Next$/);
    await answer(host, "because");
    await press(host, /^Submit$/);
    const sub = button(host, /^Submit$/) as HTMLButtonElement;
    assert.equal(sub.disabled, false);
    assert.equal(sub.querySelector("[data-testid=busy-spinner]"), null);
    assert.ok(host.querySelector("[role=alert]"));
  });

  it("shows 'This question set is gone.' and stays on the page when saving the page is a 404", async () => {
    const { host } = await show({
      save: async () => {
        throw new V1ClientError("not_found", "gone", undefined, undefined, 404);
      },
    });
    await answer(host, "Ada");
    await press(host, /^Next$/);
    assert.match(host.querySelector("[role=alert]")?.textContent ?? "", /This question set is gone\./);
    assert.equal(shownQid(host), "a");
  });

  it("with a question unanswered and a note typed, the first press arms 'Send anyway?' and the second sends the note once", async () => {
    const { host, calls } = await show();
    await type(host.querySelector(NOTE)!, "just a note"); // Next with Q1 blank is allowed only with a note
    await press(host, /^Next$/);
    await press(host, /^Submit$|Send anyway/);
    assert.equal(calls.submit.length, 0);
    assert.match(button(host, /Send anyway/)?.getAttribute("aria-label") ?? "", /isn't answered|aren't answered/);
    await press(host, /Send anyway/);
    assert.equal(calls.submit.length, 1);
    assert.equal((calls.submit[0] as { body: { note: { text: string } } }).body.note.text, "just a note");
  });

  it("Replying to a question shows a chip, and the text typed there counts as that answer at once (TH-11.6, TH-11.19)", async () => {
    const { host, calls } = await show();
    await act(async () => void (host.querySelector("[data-testid=ask-free]") as HTMLElement).click());
    assert.equal(getAskDock("t", "c1")!.label, "Name?");
    await act(async () => getAskDock("t", "c1")!.onText("Ada"));
    await press(host, /^Next$/);
    assert.deepEqual((calls.save[0] as { body: { answers: unknown } }).body.answers, { a: { value: "Ada" } });
  });

  it("tapping a free-text question docks the bar's composer there, and tapping another moves the dock; closing the sheet ends it", async () => {
    const { host } = await show();
    assert.equal(getAskDock("t", "c1"), undefined);
    await act(async () => void (host.querySelector("[data-testid=ask-free]") as HTMLElement).click());
    assert.equal(getAskDock("t", "c1")!.qid, "a");
    assert.equal(host.querySelector("[data-testid=ask-dock-slot]") !== null, true);
    await act(async () => void getAskDock("t", "c1")!.onClose());
    assert.equal(getAskDock("t", "c1"), undefined);
    await act(async () => void (host.querySelector("[data-testid=ask-free]") as HTMLElement).click());
    await act(async () => root!.unmount());
    root = null;
    assert.equal(getAskDock("t", "c1"), undefined);
  });

  it("tapping the Other box of a choice question docks the composer exactly like a free-text field", async () => {
    const { host } = await show({
      card: { tool: "ask", paged: true, fields: [{ id: "env", kind: "single", label: "Where?", options: [{ value: "s", label: "Staging" }] }] },
    });
    const other = host.querySelector("[data-testid=ask-other]") as HTMLElement;
    assert.match(other.getAttribute("placeholder") ?? "", /^Other/);
    await act(async () => void other.click());
    assert.equal(getAskDock("t", "c1")!.qid, "env");
    assert.equal(host.querySelector("[data-testid=ask-dock-slot]") !== null, true);
    assert.equal(host.querySelector("[data-testid=ask-other]"), null);
  });

  it("committing a docked answer binds it to that question on the wolf and undocks; no thread message is involved", async () => {
    const { host, calls } = await show();
    await answer(host, "Ada");
    await act(async () => getAskDock("t", "c1")!.onCommit());
    assert.deepEqual((calls.bind[0] as { body: { text: string } }).body.text, "Ada");
    assert.equal(getAskDock("t", "c1"), undefined);
  });

  it("Submit greys the whole panel with a spinner on Submit and disables every control until the card moves on; an error restores it with the message", async () => {
    let release: (() => void) | null = null;
    let fail = false;
    const { host, calls } = await show({
      submit: () =>
        new Promise((res, rej) => {
          release = () => (fail ? rej(new V1ClientError("server_error", "alpha failed", undefined, undefined, 500)) : res({}));
        }),
    });
    await answer(host, "Ada");
    await press(host, /^Next$/);
    await answer(host, "because");
    await act(async () => void button(host, /^Submit$/).click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    const body = host.querySelector("[data-testid=ask-body]")!;
    assert.equal(host.querySelector("[data-testid=ask-sheet]")!.getAttribute("aria-busy"), "true");
    assert.equal(body.className.includes("opacity-50"), true);
    assert.equal(
      [...host.querySelectorAll("button, textarea")].every((e) => (e as HTMLButtonElement).disabled),
      true,
    );
    fail = true;
    await act(async () => release!());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    assert.equal(calls.submit.length, 1);
    assert.equal(host.querySelector("[data-testid=ask-sheet]")!.getAttribute("aria-busy"), null);
    assert.equal((button(host, /^Submit$/) as HTMLButtonElement).disabled, false);
    assert.ok(host.querySelector("[role=alert]"));
  });

  it("after a successful Submit the panel stays greyed (the card is still on its way out)", async () => {
    const { host } = await show();
    await answer(host, "Ada");
    await press(host, /^Next$/);
    await answer(host, "because");
    await press(host, /^Submit$/);
    assert.equal(host.querySelector("[data-testid=ask-sheet]")!.getAttribute("aria-busy"), "true");
  });

  it("a real answer committed while the hub is unreachable keeps the text and shows why, and sends nothing", async () => {
    const { host, calls } = await show({ connection: "reconnecting" });
    await answer(host, "Ada");
    await act(async () => getAskDock("t", "c1")!.onCommit());
    assert.equal(calls.bind.length, 0);
    assert.match(getAskDock("t", "c1")!.error ?? "", /Offline: changes are off until the hub answers/);
    assert.equal(getAskDock("t", "c1")!.text, "Ada");
  });

  it("the dev demo card commits while the hub is unreachable (it never uses the hub)", async () => {
    const { host } = await show({
      connection: "reconnecting",
      card: { tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
      demo: true,
    } as never);
    await act(async () => void (host.querySelector("[data-testid=ask-free]") as HTMLElement).click());
    await act(async () => getAskDock("t", "demo-ask")!.onText("Ada"));
    await act(async () => getAskDock("t", "demo-ask")!.onCommit());
    assert.equal(getAskDock("t", "demo-ask"), undefined);
  });

  it("leaving a card hands its answers, page and note to the host, and reopening with them restores all three (TH-11.18)", async () => {
    let kept: unknown;
    let first = await show({
      onKeep: (k) => {
        kept = k;
      },
    });
    await answer(first.host, "Ada");
    await press(first.host, /^Next$/);
    await type(first.host.querySelector(NOTE)!, "my note");
    await act(async () => root!.unmount());
    root = null;
    qc?.clear();
    assert.equal((kept as { note: string; page: number }).note, "my note");
    assert.equal((kept as { page: number }).page, 1);
    const again = await show({ kept });
    assert.equal(shownQid(again.host), "b");
    await answer(again.host, "because");
    await press(again.host, /^Submit$/);
    const body = (again.calls.submit[0] as { body: { answers: unknown; note: { text: string } } }).body;
    assert.deepEqual(body.answers, { a: { value: "Ada" }, b: { value: "because" } });
    assert.equal(body.note.text, "my note");
  });

  it("dictated words join the note after what is already typed (TH-11.20)", async () => {
    const sockets: { onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; onclose: ((e: { code: number }) => void) | null }[] = [];
    const tok = { state: "ok", token: "t" };
    const dictationEnv = {
      mint: async () => tok,
      mintFresh: async () => tok,
      refresh: () => {},
      getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }),
      audioContext: () => ({
        state: "suspended",
        resume: async () => {},
        suspend: async () => {},
        createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }),
      }),
      workletNode: async () => ({ port: { onmessage: null }, connect: () => {}, disconnect: () => {} }),
      openSocket: () => {
        const k = {
          onopen: null,
          onmessage: null,
          onclose: null,
          send: () => {},
          close() {
            k.onclose?.({ code: 1000 });
          },
        } as (typeof sockets)[number] & { send(): void; close(): void };
        sockets.push(k);
        return k;
      },
    };
    const tick = () => new Promise((res) => setTimeout(res, 15));
    const { host, calls } = await show({ dictationEnv, card: { tool: "brief", paged: true, fields: [], brief: { headline: "FYI" } } });
    await type(host.querySelector(NOTE)!, "hello");
    await act(async () => {
      (host.querySelector("[data-testid=mic-button]") as HTMLElement).click();
      await tick();
    });
    const sk = sockets[0]!;
    await act(async () => {
      sk.onopen?.();
      sk.onmessage?.({ data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: "there" }] } }) });
      await tick();
    });
    await act(async () => {
      (host.querySelector("[data-testid=mic-button]") as HTMLElement).click();
      await tick();
    });
    await act(async () => {
      sk.onclose?.({ code: 1000 });
      await tick();
    });
    await press(host, /^OK$/);
    assert.equal((calls.submit[0] as { body: { note: { text: string } } }).body.note.text, "hello there");
  });

  it("the server moving the page cursor is followed, and the same value leaves the local page alone (TH-11.21)", async () => {
    const { host, rerender } = await show();
    await answer(host, "Ada");
    await press(host, /^Next$/);
    await rerender(0);
    assert.equal(shownQid(host), "b");
    await rerender(1);
    await rerender(0);
    assert.equal(shownQid(host), "a");
  });

  it("a submit that was steered into the running turn says so, and a queued one says it is held", async () => {
    const brief = { tool: "brief", paged: true, fields: [], brief: { headline: "FYI" } };
    const steered = await show({ card: brief, submit: async () => ({ disposition: "steered" }) });
    await press(steered.host, /^OK$/);
    assert.match(steered.host.querySelector("[role=status]")?.textContent ?? "", /Sent into the running turn\./);
    await act(async () => root!.unmount());
    root = null;
    qc?.clear();
    const queued = await show({ card: brief, submit: async () => ({ disposition: "queued" }) });
    await press(queued.host, /^OK$/);
    assert.match(queued.host.querySelector("[role=status]")?.textContent ?? "", /Held until the other cards are answered/);
  });

  it("a card from another thread is skipped through that thread's own skip op", async () => {
    const { host, calls } = await show({ skipForeign: true });
    await press(host, /^Skip$/);
    assert.deepEqual((calls.skip[0] as { path: { id: string; callId: string } }).path, { id: "t", callId: "c1" });
  });

  it("putting the questions away hands the note over, and reopening starts with an empty note (TH-11.17)", async () => {
    const brief = { tool: "brief", paged: true, fields: [], brief: { headline: "FYI" } };
    let handed = "";
    const first = await show({
      card: brief,
      onCollapse: (n) => {
        handed = n;
      },
    });
    await type(first.host.querySelector(NOTE)!, "later");
    await press(first.host, /^Collapse the questions$/);
    assert.equal(handed, "later");
    await act(async () => root!.unmount());
    root = null;
    qc?.clear();
    const again = await show({ card: brief });
    await press(again.host, /^OK$/);
    assert.equal((again.calls.submit[0] as { body: { note?: unknown } }).body.note, undefined);
  });

  it("the note is shared with the bar: typing shows in the shared note, an edit there shows in the field, and closing the sheet ends it (TH-14.49, .91)", async () => {
    const { getAskNote, setAskNote } = await import("./ask-note.ts");
    const { host } = await show();
    assert.equal(getAskNote("t", "c1"), "");
    await type(host.querySelector(NOTE)!, "from sheet");
    assert.equal(getAskNote("t", "c1"), "from sheet");
    await act(async () => setAskNote("t", "c1", "from bar"));
    assert.equal((host.querySelector(NOTE) as HTMLTextAreaElement).value, "from bar");
    await act(async () => root!.unmount());
    root = null;
    assert.equal(getAskNote("t", "c1"), undefined);
  });

  it("while the answer box is open a file dropped on the page goes to it, and the page tells where the drop belongs (TH-01.29)", async () => {
    const { askDropState, getAskInlineSink } = await import("./ask-note.ts");
    const { host } = await show();
    assert.deepEqual(askDropState("t"), { inlineAnswer: false, note: true });
    assert.equal(getAskInlineSink("t"), undefined);
    await act(async () => void (host.querySelector("[data-testid=ask-free]") as HTMLElement).click());
    assert.deepEqual(askDropState("t"), { inlineAnswer: true, note: true });
    assert.equal(typeof getAskInlineSink("t"), "function");
    await act(async () => root!.unmount());
    root = null;
    assert.deepEqual(askDropState("t"), { inlineAnswer: false, note: false });
  });

  it("a zero-question brief shows the headline and an OK that acknowledges it (TH-14.102)", async () => {
    const { host, calls } = await show({ card: { tool: "brief", paged: true, fields: [], brief: { headline: "Heads up: deploy done" } } });
    assert.match(host.textContent ?? "", /Heads up: deploy done/);
    await press(host, /^OK$/);
    assert.equal(calls.submit.length, 1);
  });

  it("a single-confirm tool card is required: no Skip, a typed note never arms Send anyway, Submit posts the confirm (TH-14.104)", async () => {
    const { host, calls } = await show({
      onSkip: () => {},
      card: { tool: "task_done", paged: true, fields: [{ id: "ship", kind: "confirm", label: "Ship X?" }] },
    });
    assert.equal(button(host, /^Skip$/), undefined);
    await type(host.querySelector(NOTE)!, "not yet");
    assert.equal((button(host, /^Submit$/) as HTMLButtonElement).disabled, true);
    await press(host, /^Yes$/);
    await press(host, /^Submit$/);
    assert.equal(calls.submit.length, 1);
    assert.deepEqual((calls.submit[0] as { body: { answers: unknown } }).body.answers, { ship: { value: true } });
  });

  it("a crawl_release single chooser without tradeoffs renders and submits the picked run (TH-14.105)", async () => {
    const { host, calls } = await show({
      card: {
        tool: "crawl_release",
        paged: true,
        fields: [
          {
            id: "run",
            kind: "single",
            label: "Which run?",
            allowOther: false,
            options: [
              { value: "r1", label: "Run one" },
              { value: "r2", label: "Run two" },
            ],
          },
        ],
      },
    });
    await press(host, /^Run two$/);
    await press(host, /^Submit$/);
    assert.deepEqual((calls.submit[0] as { body: { answers: unknown } }).body.answers, { run: { value: "r2" } });
  });

  it("in the bar the sheet has no note box, mic or Next/Skip; Next and Submit are published for the bar composer's send button (old chat bar)", async () => {
    const { getAskAction } = await import("./ask-note.ts");
    const { host, calls } = await show({ bare: true, onSkip: () => {}, dictationEnv: { available: true } });
    assert.equal(host.querySelector(NOTE), null);
    assert.equal(host.querySelector('[data-testid="ask-next"]'), null);
    assert.equal(host.querySelector("button[aria-label*='ictat']"), null);
    assert.doesNotMatch(host.querySelector("section")!.className, /border|rounded/);
    assert.equal(getAskAction("t", "c1")!.label, "Next");
    await act(async () => getAskAction("t", "c1")!.press());
    assert.equal((calls.save[0] as { body: { goto: number } }).body.goto, 1);
    assert.equal(getAskAction("t", "c1")!.label, "Submit");
  });

  it("keeps the header clear of the side safe areas in landscape", async () => {
    const { host } = await show();
    const header = host.querySelector("[data-testid=ask-sheet] header")!;
    assert.match(header.className, /pl-\[max\(1rem,var\(--safe-left\)\)\]/);
    assert.match(header.className, /pr-\[max\(1rem,var\(--safe-right\)\)\]/);
  });
});
