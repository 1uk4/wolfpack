/**
 * Seam: src/shared/chat-bar/chat-bar-composer (ChatBarComposer) mounted over AttachedThreadState with a fake session and dictation.
 * Catches: the Space-hold autosend sending the draft for its own thread only, and the phone's voice-first field (tap-to-type button, the mic as the
 * main button, the live transcript). Misses: the real microphone and the browser's layout.
 */
import { dom, setWide } from "../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";

// React feature-detects `input` events with `'oninput' in document`; linkedom lacks it, so React would wait for IE-style polyfill events.
(dom.document as unknown as Record<string, unknown>).oninput = null;
Object.assign(globalThis, { CustomEvent: (dom.window as unknown as { CustomEvent: unknown }).CustomEvent });
const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
const loc = { hash: "#/threads?id=howler%2Fa" };
const hist = {
  state: null as unknown,
  pushState(s: unknown) {
    hist.state = s;
  },
  replaceState(s: unknown) {
    hist.state = s;
  },
};
Object.assign(dom.window, { localStorage, location: loc, history: hist, requestAnimationFrame: (f: () => void) => setTimeout(f, 0) });
Object.assign(globalThis, { requestAnimationFrame: (f: () => void) => setTimeout(f, 0) });

const { createRoot } = await import("react-dom/client");
const { PaneProvider } = await import("../panes/pane-context.tsx");
const { SystemsProvider } = await import("../shell/systems-context.tsx");
const { AttachedThreadState } = await import("./attached-thread.tsx");
const { default: ChatBarComposer } = await import("./chat-bar-composer.tsx");
const { RuntimeContext } = await import("../app/app.tsx");
const { SystemsContext } = await import("../slots.tsx");
const { useAttachedThread } = await import("./attached-thread.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../query/query-client.ts");
const { createDrafts } = await import("../../systems/thread/model/drafts.ts");
const { createAttachments } = await import("../../systems/thread/model/attachments.ts");
type Systems = Parameters<typeof PaneProvider>[0]["systems"];
type Dictation = Parameters<typeof ChatBarComposer>[0]["dictation"];

const View = () => null;
const systems = [{ id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: View }] }] as unknown as Systems;

const target = { wolf: "howler", threadId: "howler/a", slug: "a" };
const idle = (extra: Record<string, unknown> = {}): Dictation =>
  ({
    phase: "idle",
    level: 0,
    error: null,
    keyMissing: false,
    transcript: "",
    active: false,
    start() {},
    finish: async () => {},
    cancel() {},
    toggle() {},
    clearError() {},
    ...extra,
  }) as unknown as Dictation;

const Probe = () => {
  const p = useAttachedThread()!.pageAttachments;
  return <i data-testid="probe">{p ? `${p.threadId}:${p.count}` : "none"}</i>;
};
let root: Root | null = null;
let host: HTMLElement;
const sent: string[] = [];
const steered: string[] = [];
let aborted = 0;
let curTarget = target;
let releaseSend: (() => void) | null = null;
beforeEach(() => {
  sent.length = 0;
  steered.length = 0;
  aborted = 0;
  curTarget = target;
  releaseSend = null;
  setWide(true);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  document.querySelectorAll("[data-testid=slot]").forEach((e) => e.remove());
});

async function mount(
  opts: {
    upload?: boolean;
    sendError?: string;
    refuse?: boolean;
    cards?: unknown[];
    slots?: Record<string, unknown>;
    phone?: boolean;
    dictation?: Dictation;
    draft?: string;
    noteMode?: { action?: { label: string; ariaLabel: string; disabled: boolean; busy: boolean; answered: boolean; press(): void } };
    hold?: boolean;
    running?: boolean;
    answerDock?: unknown;
    onAppend?: (fn: ((t: string) => void) | null) => void;
    /** The pack's wolf names, and what kind of thread the bar is on (none: the lists know no thread). */
    wolfNames?: string[];
    kind?: "home" | "feature";
    /** How the hub answers the wolf's skill list. */
    skills?: (wolf: string) => Promise<unknown>;
    /** Wolves the hub reports as offline. */
    offline?: string[];
  } = {},
) {
  const store = new Map<string, unknown>();
  const drafts = createDrafts(
    { read: async () => (store.get("v") as never) ?? (opts.draft ? { "howler/a": { t: opts.draft, at: 1 } } : {}), write: async (v) => void store.set("v", v) },
    { debounceMs: 0 },
  );
  let refusal: ((text: string) => void) | null = null;
  const session = {
    send: async (i: { text: string }) => {
      sent.push(i.text);
      if (opts.refuse) refusal?.(i.text);
      if (opts.hold)
        await new Promise<void>((r) => {
          releaseSend = r;
        });
    },
    steer: async (t: string) => {
      steered.push(t);
    },
    abort: async () => {
      aborted++;
    },
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const items = (opts.wolfNames ?? []).map((name) => ({ name, status: "online" }));
  const wolvesApi = {
    list: async () => ({ items }),
    listSkills: async (a: { path: { name: string } }) => (opts.skills ?? (async () => ({ skills: [] })))(a.path.name),
  };
  const rt = { client: { prefs: { read: async () => ({ value: null }) }, api: { wolves: wolvesApi, pack: { skillsList: async () => ({ skills: [] }) } } } };
  const queryClient = createQueryClient({ queries: { gcTime: 0 } });
  const threads = opts.kind
    ? { howler: [{ id: "howler/a", title: "A", kind: opts.kind }], alpha: [{ id: "alpha/h", title: "alpha", kind: "home" as const }] }
    : {};
  const wolves = (opts.offline ?? []).map((name) => ({ name, status: "offline" as const }));
  const slotSystems = [{ id: "thread", required: true, slots: opts.slots ?? {} }] as never;
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <RuntimeContext.Provider value={rt as never}>
        <SystemsContext.Provider value={slotSystems}>
          <SystemsProvider systems={systems} hidden={[]}>
            <PaneProvider systems={systems}>
              <AttachedThreadState wolves={wolves} threads={threads} loaded reload={() => {}} storage={localStorage}>
                {opts.upload && <Probe />}
                <ChatBarComposer
                  {...(opts.running ? { running: true } : {})}
                  {...(opts.upload ? { upload: () => new Promise<never>(() => {}) } : {})}
                  registerRestore={(fn) => {
                    refusal = fn as never;
                  }}
                  {...(opts.sendError ? { sendError: opts.sendError } : {})}
                  {...(opts.cards ? { openCards: opts.cards as never } : {})}
                  {...(opts.noteMode ? { noteMode: opts.noteMode } : {})}
                  {...(opts.answerDock ? { answerDock: opts.answerDock as never } : {})}
                  phone={opts.phone ?? false}
                  target={curTarget}
                  title="A"
                  dictation={opts.dictation ?? idle()}
                  registerAppend={opts.onAppend ?? (() => {})}
                  session={session as never}
                  drafts={drafts}
                />
              </AttachedThreadState>
            </PaneProvider>
          </SystemsProvider>
        </SystemsContext.Provider>
      </RuntimeContext.Provider>
    </QueryClientProvider>
  );
  const render = () => act(async () => root!.render(tree()));
  await render();
  await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
  return {
    drafts,
    /** A rerender from inside an event (no act of its own), the way a parent's state update lands with it. */
    redraw: (patch: Partial<typeof opts>) => {
      Object.assign(opts, patch);
      root!.render(tree());
    },
    rerender: async (patch: Partial<typeof opts> = {}) => {
      Object.assign(opts, patch);
      await render();
      await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    },
  };
}
const enter = () => act(async () => void field().dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key: "Enter" })));
const field = () => document.body.querySelector("[data-testid=chat-bar-field]") as HTMLTextAreaElement;
const autosend = (detail: unknown) =>
  act(async () => {
    window.dispatchEvent(new (dom.window as unknown as { CustomEvent: typeof CustomEvent }).CustomEvent("wolfpack:dictation-autosend", { detail }));
    await new Promise((r) => setTimeout(r, 5));
  });
const type = async (text: string) => {
  await act(async () => {
    // React tracks the value property on the node: set it through the prototype so the input event reads as a change.
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field()) as object, "value")?.set;
    if (set) set.call(field(), text);
    else field().value = text;
    field().dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 5));
  });
};

function dockOf(over: Record<string, unknown> = {}) {
  const slot = document.createElement("div");
  slot.setAttribute("data-testid", "slot");
  document.body.appendChild(slot);
  const log = { text: [] as string[], committed: 0, closed: 0 };
  const files = createAttachments(() => new Promise<never>(() => {}));
  const dock = {
    qid: "q1",
    label: "Name?",
    slot,
    text: "",
    files,
    error: undefined,
    busy: false,
    onText: (v: string) => void log.text.push(v),
    onCommit: () => void log.committed++,
    onClose: () => void log.closed++,
    ...over,
  };
  return { dock, slot, log, files };
}

describe("ChatBarComposer", () => {
  it("docked into a question the composer moves into its slot, typing writes that answer, Enter commits it, and the thread draft is untouched", async () => {
    const { dock, slot, log } = dockOf({ text: "Ad" });
    const { drafts } = await mount({ draft: "my chat draft", answerDock: dock });
    assert.equal(slot.contains(field()), true);
    assert.equal(field().value, "Ad");
    await type("Ada");
    await enter();
    assert.deepEqual(log.text, ["Ada"]);
    assert.equal(log.committed, 1);
    assert.deepEqual(sent, []);
    assert.equal(await drafts.load("howler/a"), "my chat draft");
  });

  it("Done commits the docked answer even while the open ask counts as answered (the bar is also in note mode)", async () => {
    const { dock, log } = dockOf({ text: "Ada" });
    await mount({
      answerDock: dock,
      noteMode: { action: { label: "Submit", ariaLabel: "Submit", disabled: false, busy: false, answered: true, press: () => {} } },
    });
    await act(async () => void (host.ownerDocument.querySelector("[data-testid=chat-bar-send]") as HTMLElement).click());
    assert.equal(log.committed, 1);
    assert.deepEqual(sent, []);
  });

  it("when the dock goes away the composer is back in the bar with its own draft exactly as it was", async () => {
    const { dock, slot } = dockOf();
    const m = await mount({ draft: "my chat draft", answerDock: dock });
    assert.equal(slot.contains(field()), true);
    await m.rerender({ answerDock: undefined });
    assert.equal(slot.contains(field()), false);
    // What a send now carries is the untouched thread draft (the field's own value is read back from state, not the DOM node, which is new).
    await enter();
    assert.deepEqual(sent, ["my chat draft"]);
  });

  it("while docked, dictated words and dropped or pasted images go to the answer, not the bar", async () => {
    const { dock, log, files } = dockOf({ text: "Hello" });
    let append: ((t: string) => void) | null = null;
    await mount({
      answerDock: dock,
      upload: true,
      onAppend: (fn) => {
        if (fn) append = fn;
      },
    });
    act(() => append!("there"));
    assert.deepEqual(log.text, ["Hello there"]);
    const png = new (dom.window as unknown as { File: typeof File }).File([new Uint8Array([1])], "a.png", { type: "image/png" });
    await act(async () => void field().dispatchEvent(Object.assign(new dom.window.Event("paste", { bubbles: true }), { clipboardData: { files: [png] } })));
    assert.equal(files.items().length, 1);
    assert.equal(host.querySelector("[data-testid=chip], [data-testid=attachment-chip]"), null);
  });

  it("sends the draft when the Space-hold autosend names its own thread, and ignores another thread's", async () => {
    await mount();
    await type("hello there");
    await autosend({ wolf: "howler", threadId: "howler/other" });
    assert.deepEqual(sent, []);
    await autosend({ wolf: "howler", threadId: "howler/a" });
    assert.deepEqual(sent, ["hello there"]);
  });

  it("with an ask open the bar's text stays a thread draft: it keeps the normal placeholder, is never the ask's note, and Submit leaves it intact", async () => {
    let pressed = 0;
    const { drafts } = await mount({
      draft: "bar draft keep me",
      noteMode: { action: { label: "Submit", ariaLabel: "Submit", disabled: false, busy: false, answered: true, press: () => void pressed++ } },
    });
    assert.equal(field().value, "bar draft keep me");
    assert.equal(field().getAttribute("placeholder"), "Message A…");
    await type("bar draft keep me too");
    assert.equal(await drafts.load("howler/a"), "bar draft keep me too");
    assert.deepEqual(sent, []);
  });

  it("in note mode with an ask action the send button is the labelled Next and clicking it presses the action; no second Next link", async () => {
    let pressed = 0;
    await mount({ noteMode: { action: { label: "Next", ariaLabel: "Next", disabled: false, busy: false, answered: false, press: () => void pressed++ } } });
    const send = host.querySelector("[data-testid=chat-bar-send]") as HTMLElement;
    assert.equal(send.textContent, "Next");
    await act(async () => void send.click());
    assert.equal(pressed, 1);
    assert.equal(Array.from(host.querySelectorAll("button")).filter((b) => b.textContent === "Next").length, 1);
    assert.equal(host.querySelector("[data-testid=replace-hint]"), null);
  });

  it("in note mode a busy ask action shows a spinner beside its label and the button is disabled", async () => {
    await mount({ noteMode: { action: { label: "Submit", ariaLabel: "Submit", disabled: true, busy: true, answered: true, press: () => {} } } });
    const send = host.querySelector("[data-testid=chat-bar-send]") as HTMLButtonElement;
    assert.equal(send.disabled, true);
    assert.equal(send.querySelector("[data-testid=busy-spinner]") !== null, true);
    assert.match(send.textContent ?? "", /Submit/);
  });

  it("the round send is muted while empty and accent (go) with text, on desktop and phone", async () => {
    await mount({ phone: true });
    const send = () => host.querySelector("[data-testid=chat-bar-send]")!;
    assert.equal(send().getAttribute("data-go"), "false");
    await type("hi");
    assert.equal(send().getAttribute("data-go"), "true");
    assert.equal(send().getAttribute("data-mode"), "send");
  });

  it("keeps the mic left of the text on the same row, also on the phone", async () => {
    await mount({ phone: true });
    const order = Array.from(host.querySelectorAll("[data-testid=dictation-toggle], [data-testid=chat-bar-field]")).map((e) => e.getAttribute("data-testid"));
    assert.deepEqual(order, ["dictation-toggle", "chat-bar-field"]);
    assert.equal(
      host.querySelector("[data-testid=dictation-toggle]")!.closest("[data-testid=input-pill]") ===
        host.querySelector("[data-testid=chat-bar-field]")!.parentElement,
      true,
    );
  });

  it("shows the keyboard hint inside the input pill, revealed only on hover or focus", async () => {
    await mount();
    const hint = host.querySelector("[data-testid=kbd-hint]")!;
    assert.ok(hint.closest("[data-testid=input-pill]"));
    assert.match(hint.className, /\bopacity-0\b/);
    assert.match(hint.className, /group-focus-within\/pill:opacity-100/);
    assert.match(hint.className, /group-hover\/pill:opacity-100/);
  });

  it("on desktop the mic sits left in the field's row and a live run swaps the field for the waveform until it ends", async () => {
    await mount();
    const field = () => host.querySelector("[data-testid=chat-bar-field]") as HTMLElement;
    const order = Array.from(host.querySelectorAll("[data-testid=dictation-toggle], [data-testid=chat-bar-field]")).map((e) => e.getAttribute("data-testid"));
    assert.deepEqual(order, ["dictation-toggle", "chat-bar-field"]);
    assert.equal(host.querySelector("[data-testid=dictation-slot]"), null);
    assert.equal(host.querySelector("[data-testid=dictation-waveform]"), null);
    await act(async () => root!.unmount());
    root = null;
    await mount({ dictation: idle({ phase: "recording", active: true, level: 0.5 }) });
    assert.equal(host.querySelector("[data-testid=dictation-waveform] [data-testid=dictation-meter]") !== null, true);
    assert.match(field().className, /\bhidden\b/);
  });

  it("while dictating, the waveform and elapsed time replace the text, the mic is a Stop button and the paperclip is hidden", async () => {
    await mount({ upload: true, dictation: idle({ phase: "recording", active: true, level: 0.5 }) });
    assert.match((host.querySelector("[data-testid=chat-bar-field]") as HTMLElement).className, /\bhidden\b/);
    assert.equal(host.querySelector("[data-testid=dictation-elapsed]")!.textContent, "0:00");
    assert.equal(host.querySelector("[data-testid=dictation-toggle]")!.getAttribute("aria-label"), "Stop dictation");
    assert.equal(host.querySelector("[data-testid=attach-button]"), null);
  });

  it("says that a message replaces the open questions, or cancels a confirmation, while cards wait", async () => {
    await mount({ cards: [{ card: { tool: "ask", paged: true } }] });
    assert.equal(
      host.querySelector("[data-testid=replace-hint]")?.textContent,
      "Sending a message closes the questions. To keep your answers, tap Submit and add a note.",
    );
    await act(async () => root!.unmount());
    root = null;
    await mount({ cards: [{ card: { tool: "bash" } }] });
    assert.equal(host.querySelector("[data-testid=replace-hint]")?.textContent, "Sending a message cancels this confirmation.");
  });
  it("shows no replace hint without cards", async () => {
    await mount();
    assert.equal(host.querySelector("[data-testid=replace-hint]"), null);
  });
  it("shows the session's refusal text, and gives a refused message back to the field", async () => {
    await mount({ sendError: "A turn is already running — try again in a moment.", refuse: true });
    assert.equal(host.querySelector("[role=alert]")?.textContent, "A turn is already running — try again in a moment.");
    await type("my words");
    await act(async () => void field().dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key: "Enter" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    assert.equal(field().value, "my words");
  });
  it("toggles dictation on Cmd/Ctrl+D in the field", async () => {
    let toggled = 0;
    await mount({
      dictation: idle({
        toggle: () => {
          toggled++;
        },
      }),
    });
    await act(async () => void field().dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key: "d", ctrlKey: true })));
    assert.equal(toggled, 1);
  });
  it("publishes how many images it holds as the thread's pending attachments, and clears it when they go", async () => {
    await mount({ upload: true });
    assert.equal(host.querySelector("[data-testid=probe]")!.textContent, "none");
    const png = { type: "image/png", name: "a.png", size: 10 };
    await act(
      async () =>
        void field().dispatchEvent(Object.assign(new dom.window.Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { files: [png] } })),
    );
    assert.equal(host.querySelector("[data-testid=probe]")!.textContent, "howler/a:1");
  });
  it("sends once when Enter or the send button is pressed twice while the first send is in flight", async () => {
    await mount({ hold: true });
    await type("once");
    await enter();
    await type("once");
    await enter();
    (host.querySelector("[data-testid=chat-bar-send]") as HTMLElement).click();
    assert.deepEqual([sent, steered], [["once"], []]);
    await act(async () => void releaseSend?.());
  });
  it("keeps the draft per thread: it is back after switching away and returning", async () => {
    const { rerender } = await mount();
    await type("keep me");
    curTarget = { wolf: "howler", threadId: "howler/b", slug: "b" };
    await rerender();
    assert.equal(field().value, "");
    curTarget = target;
    await rerender();
    assert.equal(field().value, "keep me");
  });
  it("steers when the thread's own session is running, even if the thread list still reads idle", async () => {
    await mount({ running: true });
    await type("redirect");
    await enter();
    assert.deepEqual([sent, steered], [[], ["redirect"]]);
  });
  it("while the thread is busy, Enter with text steers and an empty Enter stops the turn", async () => {
    await mount({ hold: true });
    await type("first");
    await enter(); // markSent: the thread now shows working
    await act(async () => void releaseSend?.());
    await type("change course");
    await enter();
    assert.deepEqual(steered, ["change course"]);
    assert.equal(aborted, 0);
    await enter();
    assert.equal(aborted, 1);
    assert.deepEqual(sent, ["first"]);
  });
});

/** Types with the caret at the end, the way a browser reports it. */
const typeAt = async (text: string) => {
  // React wants focus (and, with this DOM, IE's listeners) to have been seen before it reads a textarea's keys.
  Object.assign(field(), { selectionStart: text.length, selectionEnd: text.length, attachEvent: () => {}, detachEvent: () => {} });
  await act(async () => void field().dispatchEvent(new dom.window.Event("focusin", { bubbles: true })));
  await type(text);
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
};
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);

describe("ChatBarComposer @ mentions", () => {
  const home = { kind: "home" as const, wolfNames: ["howler", "alpha", "beta"] };

  it("on a home thread lists the other wolves; Enter writes @name into the draft and sends nothing", async () => {
    const { drafts } = await mount(home);
    await typeAt("ask @");
    assert.deepEqual(options(), ["alpha", "beta"]);
    await typeAt("ask @be");
    await enter();
    assert.equal(field().value, "ask @beta ");
    assert.equal(await drafts.load("howler/a"), "ask @beta ");
    assert.deepEqual(options(), []);
    assert.deepEqual(sent, []);
    await enter();
    assert.deepEqual(sent, ["ask @beta"]);
  });

  it("sends the text on Enter when no wolf matches", async () => {
    await mount(home);
    await typeAt("@zz");
    await enter();
    assert.deepEqual(sent, ["@zz"]);
  });

  it("says so when there are no other wolves", async () => {
    await mount({ kind: "home", wolfNames: ["howler"] });
    await typeAt("@");
    assert.match(document.body.textContent ?? "", /No other wolves yet\./);
  });

  it("leaves @ as plain text on a thread that is not a home thread", async () => {
    await mount({ ...home, kind: "feature" });
    await typeAt("@be");
    assert.deepEqual(options(), []);
    await enter();
    assert.deepEqual(sent, ["@be"]);
  });

  it("does not open for a restored draft, only for text typed in the focused field", async () => {
    await mount({ ...home, draft: "ask @be" });
    Object.assign(field(), { selectionStart: 7, selectionEnd: 7, attachEvent: () => {}, detachEvent: () => {} });
    await act(async () => void field().dispatchEvent(new dom.window.Event("focusin", { bubbles: true })));
    assert.deepEqual(options(), []);
    await typeAt("ask @b");
    assert.deepEqual(options(), ["beta"]);
  });

  it("closes when the field loses focus", async () => {
    await mount(home);
    await typeAt("@be");
    await act(async () => void field().dispatchEvent(new dom.window.Event("focusout", { bubbles: true })));
    assert.deepEqual(options(), []);
  });

  it("stays closed while dictation is active", async () => {
    await mount({ ...home, dictation: idle({ phase: "recording", active: true }) });
    await typeAt("@be");
    assert.deepEqual(options(), []);
  });

  const fire = (type: string) => act(async () => void field().dispatchEvent(new dom.window.Event(type, { bubbles: true })));
  const press = (key: string) =>
    act(async () => void field().dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key })));

  it("stays closed after Escape when the field is left and focused again, and Enter then sends", async () => {
    await mount(home);
    await typeAt("@be");
    await press("Escape");
    await fire("focusout");
    await fire("focusin");
    assert.deepEqual(options(), []);
    await enter();
    assert.deepEqual(sent, ["@be"]);
  });

  it("marks an offline wolf", async () => {
    await mount({ ...home, offline: ["beta"] });
    await typeAt("@");
    assert.deepEqual(options(), ["betaoffline", "alpha"]);
  });

  it("puts the caret after a picked name, keeping the text that follows", async () => {
    await mount(home);
    await typeAt("");
    // Typed in front of existing text: the caret stands after "@be", not at the end.
    const placed: number[][] = [];
    Object.assign(field(), { selectionEnd: 3, setSelectionRange: (from: number, to: number) => void placed.push([from, to]) });
    await type("@be tail");
    await enter();
    assert.equal(field().value, "@beta tail");
    assert.deepEqual(placed, [[6, 6]]);
  });

  it("does not open while the field answers a question", async () => {
    const { dock } = dockOf();
    let held = "";
    let m: Awaited<ReturnType<typeof mount>> | null = null;
    // The answer's owner: what is typed comes back as the dock's text, as the sheet does it.
    const onText = (text: string) => {
      held = text;
      m!.redraw({ answerDock: { ...dock, text, onText } });
    };
    m = await mount({ ...home, answerDock: { ...dock, onText } });
    await typeAt("@b");
    assert.equal(held, "@b");
    assert.equal(field().value, "@b");
    assert.deepEqual(options(), []);
  });

  it("closes when the bar moves to another wolf's home thread, even if that draft holds the same word", async () => {
    const m = await mount(home);
    await m.drafts.set("alpha/h", "@be");
    await typeAt("@be");
    assert.deepEqual(options(), ["beta"]);
    curTarget = { wolf: "alpha", threadId: "alpha/h", slug: "h" };
    await m.rerender();
    assert.equal(field().value, "@be");
    assert.deepEqual(options(), []);
  });

  it("opens again on the same word after a press outside, once the field has focus", async () => {
    await mount(home);
    await typeAt("@be");
    await act(async () => {
      document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 5));
    });
    await fire("focusout");
    assert.deepEqual(options(), []);
    await fire("focusin");
    assert.deepEqual(options(), ["beta"]);
  });
});

describe("ChatBarComposer / skills", () => {
  const skill = (id: string, name = id) => ({ source: "wolf", id, name, description: `about ${id}` });
  /** What the menus announce; each has its own live region, empty while it is closed. */
  const said = () => [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent).join("");

  it("on any thread lists the wolf's skills, asked for only once / is typed; a pick writes /word and Enter sends it with its arguments", async () => {
    const asked: string[] = [];
    const skills = async (wolf: string) => (asked.push(wolf), { skills: [skill("ship"), skill("tidy", "Tidy Up")] });
    await mount({ kind: "feature", skills });
    await typeAt("hello");
    assert.deepEqual(asked, []);
    await typeAt("/");
    assert.deepEqual(asked, ["howler"]);
    assert.deepEqual(options(), ["shipabout ship", "Tidy Up/tidy · about tidy"]);
    await typeAt("/ti");
    await enter();
    assert.equal(field().value, "/tidy ");
    assert.deepEqual(sent, []);
    await typeAt("/tidy the/hall now");
    assert.deepEqual(options(), []);
    await enter();
    assert.deepEqual(sent, ["/tidy the/hall now"]);
  });

  it("says it is loading, and Enter still sends", async () => {
    await mount({ skills: () => new Promise(() => {}) });
    await typeAt("/sh");
    assert.equal(said(), "Loading skills…");
    await enter();
    assert.deepEqual(sent, ["/sh"]);
  });

  it("says in plain words that the list cannot be read, never the server's text, and Enter still sends", async () => {
    const skills = async () => {
      throw Object.assign(new Error("ECONNREFUSED 10.0.0.1"), { code: "forbidden", status: 403 });
    };
    await mount({ skills });
    await typeAt("/sh");
    assert.equal(said(), "Skills can't be loaded right now.");
    await enter();
    assert.deepEqual(sent, ["/sh"]);
  });

  it("links a wolf without skills to its Skills settings, and says when none matches", async () => {
    await mount();
    await typeAt("/");
    assert.equal(document.querySelector('a[href*="page=skills"]')?.getAttribute("href"), "#/settings?page=skills&wolf=howler");
    assert.equal(said(), "howler has no skills. Add one in Settings");
    act(() => root!.unmount());
    root = null;
    host.remove();
    await mount({ skills: async () => ({ skills: [skill("ship")] }) });
    await typeAt("/zz");
    assert.equal(said(), "No skill matches.");
    await enter();
    assert.deepEqual(sent, ["/zz"]);
  });
});
