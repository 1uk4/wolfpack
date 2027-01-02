/** Seam: src/systems/thread/views/ask/AskMounts (Sheet) on a phone: a full-screen layer, put away to a reopen strip (TH-11.5). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
(dom.document as unknown as Record<string, unknown>).oninput = null;
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node", "HTMLInputElement", "HTMLTextAreaElement"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { Sheet } = await import("../../systems/thread/views/ask/ask-mounts.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../query/query-client.ts");
const { RuntimeContext } = await import("../app/app.tsx");

let root: Root | null = null;
const qc = createQueryClient();
afterEach(async () => {
  qc.clear();
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const pending = {
  callId: "c1",
  threadId: "t",
  raisedAt: "2026-12-03T09:00:00.000Z",
  card: { tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
};

it("putting the sheet away hands the typed note to the thread's draft once (TH-11.17)", async () => {
  const writes: unknown[] = [];
  const prefs = {
    read: async () => ({ value: {} }),
    write: async (_k: string, v: unknown) => {
      writes.push(v);
    },
  };
  const rt = { client: { api: { threads: { putCardNote: async () => ({}) } }, prefs } } as never;
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <RuntimeContext.Provider value={rt}>
        <QueryClientProvider client={qc}>
          <Sheet threadId="t" cards={[pending] as never} onSkip={() => undefined} />
        </QueryClientProvider>
      </RuntimeContext.Provider>,
    ),
  );
  const ta = document.querySelector('textarea[aria-label="Add a note to your answers…"]') as HTMLTextAreaElement;
  assert.ok(ta, "note box present");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ta) as object, "value")?.set;
    set?.call(ta, "call me later");
    ta.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  const away = Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "Collapse the questions")!;
  await act(async () => {
    (away as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 400));
  });
  assert.equal(ta.value, "call me later");
  assert.equal(writes.length, 1);
  assert.equal((writes[0] as Record<string, { t: string }>)["t"]!.t, "call me later");
});

it("focusing a composer folds the open ask to the reopen strip (TH-14.24)", async () => {
  const rt = {
    client: { api: { threads: { putCardNote: async () => ({}) } }, prefs: { read: async () => ({ value: {} }), write: async () => undefined } },
  } as never;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const field = document.createElement("textarea");
  field.setAttribute("data-testid", "composer-field");
  document.body.appendChild(field);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <RuntimeContext.Provider value={rt}>
        <QueryClientProvider client={qc}>
          <Sheet threadId="t" cards={[pending] as never} onSkip={() => undefined} />
        </QueryClientProvider>
      </RuntimeContext.Provider>,
    ),
  );
  assert.ok(document.querySelector('textarea[aria-label="Add a note to your answers…"]'));
  await act(async () => {
    field.dispatchEvent(new window.Event("focusin", { bubbles: true }));
  });
  assert.equal(document.querySelector('textarea[aria-label="Add a note to your answers…"]') === null, true);
  assert.ok(document.querySelector('[data-testid="ask-reopen"]') === null, "no strip");
  assert.ok(!(document.body.textContent ?? "").includes("Questions waiting"));
});

it("on a phone a waiting questionnaire opens no modal and no strip by itself", async () => {
  const rt = { client: { api: { threads: { putCardNote: async () => ({}) } }, prefs: { read: async () => ({ value: [] }) } } } as never;
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <RuntimeContext.Provider value={rt}>
        <QueryClientProvider client={qc}>
          <Sheet threadId="t" inBar cards={[pending] as never} onSkip={() => undefined} />
        </QueryClientProvider>
      </RuntimeContext.Provider>,
    ),
  );
  assert.ok(document.querySelector('[data-testid="ask-sheet-modal"]') === null);
  assert.ok(document.querySelector('[data-testid="ask-sheet"]') === null);
  assert.ok(!(document.body.textContent ?? "").includes("Questions waiting"));
});

it("typing a note never shows an error when its background save fails: the submit carries the note", async () => {
  const rt = {
    client: {
      api: {
        threads: {
          putCardNote: async () => {
            throw new Error("boom");
          },
        },
      },
      prefs: { read: async () => ({ value: [] }), write: async () => undefined },
    },
  } as never;
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <RuntimeContext.Provider value={rt}>
        <QueryClientProvider client={qc}>
          <Sheet threadId="t" cards={[pending] as never} onSkip={() => undefined} />
        </QueryClientProvider>
      </RuntimeContext.Provider>,
    ),
  );
  const ta = document.querySelector('textarea[aria-label="Add a note to your answers…"]') as HTMLTextAreaElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ta) as object, "value")?.set;
    set?.call(ta, "a note");
    ta.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 600));
  });
  assert.equal((document.body.textContent ?? "").includes("Could not save the note."), false);
  assert.equal(ta.value, "a note");
});

const phoneRt = {
  client: { api: { threads: { putCardNote: async () => ({}) } }, prefs: { read: async () => ({ value: [] }), write: async () => undefined } },
} as never;
const renderSheet = async (cards: unknown[]) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <RuntimeContext.Provider value={phoneRt}>
        <QueryClientProvider client={qc}>
          <Sheet threadId="t" cards={cards as never} onSkip={() => undefined} />
        </QueryClientProvider>
      </RuntimeContext.Provider>,
    ),
  );
};

it("a questionnaire the wolf sent again replaces the older one: one sheet, no '1 of N' queue count (work-wolfpack-MxtERAW)", async () => {
  const again = (id: string) => ({ ...pending, callId: id });
  await renderSheet([again("c1"), again("c2"), again("c3")]);
  assert.equal(document.querySelectorAll('[data-testid="ask-sheet"]').length, 1);
  assert.equal(document.body.textContent?.includes("1 of 3"), false);
  assert.equal(document.body.textContent?.includes("· you"), false);
});

it("a message the owner sent while the questions were put away closes them: nothing is left on screen (work-wolfpack-MxtERAW)", async () => {
  const { supersedeAsks } = await import("./ask-note.ts");
  await renderSheet([{ ...pending, callId: "c9" }]);
  assert.ok(document.querySelector('[data-testid="ask-sheet"]'));
  await act(async () => supersedeAsks(["c9"]));
  assert.ok(document.querySelector('[data-testid="ask-sheet"]') === null);
  assert.ok(document.querySelector('[data-testid="ask-reopen"]') === null);
});

/** The dev fixture: localStorage wolfpack.dev.askDemo=1 puts a sample questionnaire at the source the sheet reads (Sheet's cards), never at the hub. */
it("with the dev demo flag the sheet renders 'Sample questions' once the badge opens it, and Submit never reaches the hub: it resolves after 1.5 s and clears the card", async () => {
  const store = new Map<string, string>([["wolfpack.dev.askDemo", "1"]]);
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: () => {}, removeItem: () => {} } });
  const { setAskOpened } = await import("./ask-note.ts");
  const { resetAskDemo } = await import("./ask-demo.ts");
  resetAskDemo();
  const hubCalls: string[] = [];
  const trap = new Proxy(
    {},
    {
      get: (_t, name) => async () => {
        hubCalls.push(String(name));
        return {};
      },
    },
  );
  const rt = { client: { api: { threads: trap }, prefs: { read: async () => ({ value: [] }), write: async () => undefined } } } as never;
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <RuntimeContext.Provider value={rt}>
        <QueryClientProvider client={qc}>
          <Sheet threadId="t9" inBar cards={[]} onSkip={() => undefined} />
        </QueryClientProvider>
      </RuntimeContext.Provider>,
    ),
  );
  assert.ok(document.querySelector('[data-testid="ask-sheet"]') === null, "closed until the badge opens it");
  await act(async () => setAskOpened("t9", true)); // the badge's "Open questions" press
  assert.match(document.body.textContent ?? "", /Sample questions/);
  const submit = () => Array.from(document.querySelectorAll("button")).find((b) => /^Submit$/.test(b.textContent ?? ""))!;
  await act(async () => {
    (submit() as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 300));
  });
  assert.equal(document.querySelector('[data-testid="ask-sheet"]')!.getAttribute("aria-busy"), "true", "the loader shows while the demo submit waits");
  await act(async () => {
    await new Promise((r) => setTimeout(r, 1500));
  });
  assert.ok(document.querySelector('[data-testid="ask-sheet"]') === null, "the demo card is cleared");
  assert.deepEqual(hubCalls, []);
  delete (globalThis as Record<string, unknown>).localStorage;
  resetAskDemo();
});

it("a wanted older card or a sub-agent's card is the one on screen, and unsent picks survive leaving it (work-wolfpack-Z2G4aVd)", async () => {
  const { requestCard, resetWantedCard } = await import("./run/wanted-card.tsx");
  const { setAskOpened } = await import("./ask-note.ts");
  const ask = (callId: string, extra: object = {}) => ({
    ...pending,
    callId,
    threadId: "w",
    card: { tool: "ask", paged: true, fields: [{ id: "a", kind: "single", label: callId, options: [{ value: "x", label: "Pick X" }] }] },
    ...extra,
  });
  const cards = [ask("old"), ask("sub", { threadId: "w.child", source: { kind: "subagent", label: "s" } }), ask("new")];
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const show = (list: unknown[]) =>
    act(async () =>
      root!.render(
        <RuntimeContext.Provider value={phoneRt}>
          <QueryClientProvider client={qc}>
            <Sheet key={list.length} threadId="w" inBar cards={list as never} onSkip={() => undefined} />
          </QueryClientProvider>
        </RuntimeContext.Provider>,
      ),
    );
  const shownCall = () => document.querySelector('[data-testid="ask-sheet"]')?.getAttribute("data-call-id");
  const picked = () => document.querySelector('[data-testid="ask-question"] [aria-checked="true"], [data-testid="ask-question"] input:checked') !== null;
  await act(async () => {
    requestCard("w", "w", "old");
    setAskOpened("w", true);
  });
  await show(cards);
  assert.equal(shownCall(), "old");
  const option = [...document.querySelectorAll('[data-testid="ask-choices"] button, [data-testid="ask-choices"] input')][0] as HTMLElement;
  await act(async () => option.click());
  assert.equal(picked(), true);
  await act(async () => root!.unmount());
  root = createRoot(host);
  await show(cards);
  assert.equal(shownCall(), "old");
  assert.equal(picked(), true);
  await act(async () => requestCard("w", "w", "sub"));
  assert.equal(shownCall(), "sub");
  resetWantedCard();
});
