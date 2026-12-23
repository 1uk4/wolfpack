import { createConnectionStore, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { generateMachineKeyPair, keyFingerprint, unseal } from "@wolfpack/client/browser";

const { PackPage } = await import("./index.tsx");

afterEach(unmountView);

const SECRET = "sk-ant-api03-SECRETVALUE0123456789abcdefghijklmnopqrstuvwxyz";
const Ev = () => (globalThis.window as unknown as { Event: typeof Event }).Event;
const click = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new (Ev())("click", { bubbles: true }));
    await tick();
  });
const btn = (host: Element, re: RegExp) =>
  [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "") || re.test(b.getAttribute("aria-label") ?? "")) as HTMLButtonElement;
/** Polls (in act, so React flushes) until `get` returns something, so a slow machine waits longer instead of racing fixed delays. */
async function waitFor<T>(get: () => T | null | undefined | false, what: string | (() => string), ms = 2000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`);
    await act(async () => {
      await tick(10);
    });
  }
}
const row = (host: Element) => host.querySelector("[data-testid=keys-row-chat-anthropic-acme]");
/** The phone row is a button only when the machine can take keys; it opens the editor with only that machine picked. */
const openEditor = async (host: Element) => {
  await click(await waitFor(() => (row(host)?.tagName === "BUTTON" ? row(host) : null), "the acme row as a button"));
  return waitFor(() => host.querySelector("input[type=password]") as HTMLInputElement | null, "the key field");
};
const sendBtn = (host: Element) => btn(host, /send sealed to/i);
const waitText = (host: Element, re: RegExp) => waitFor(() => re.test(text(host)), `text ${re}`);
/** The key box is controlled: set it through the native setter so React sees the input event. */
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set;
    if (set) set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });

async function fakeApi(over: { changed?: boolean; noKey?: boolean; commandOk?: boolean; set?: boolean } = {}) {
  const pair = await generateMachineKeyPair();
  const calls = {
    ack: [] as { path: { id: string }; body: { fingerprint: string } }[],
    command: [] as { path: { id: string }; body: { kind: string; args?: { slot: string }; sealed?: string; id?: string } }[],
  };
  const api = {
    machines: {
      list: async () => ({ revision: 1, etag: "e.1", machines: [{ name: "acme", link: "online", channel: "stable", roles: ["worker"] }] }),
      keys: async () => ({
        keys: [{ name: "anthropic", set: over.set === true }],
        ...(over.noKey ? {} : { machineKey: { publicKey: pair.publicKey, fingerprint: await keyFingerprint(pair.publicKey), changed: over.changed === true } }),
      }),
      command: async (a: (typeof calls.command)[number]) => {
        calls.command.push(a);
        return { id: a.body.id ?? "c", ok: over.commandOk !== false, ...(over.commandOk === false ? { code: "timeout" } : {}) };
      },
      ackKey: async (a: (typeof calls.ack)[number]) => {
        calls.ack.push(a);
        return { ok: true };
      },
    },
    presence: {
      get: async () => ({
        machines: [{ id: "acme", machine: "acme", link: "online", at: 1, ageS: 4, versions: {}, entries: [] }],
        wolves: [],
        consoles: [],
        hub: {},
      }),
    },
  };
  return { api, calls, pair };
}

describe("Pack keys: the grid and the sealed editor", () => {
  it("marks the machine named in the link's machine parameter", async () => {
    const f = await fakeApi();
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys&machine=acme", api: f.api });
    await waitFor(() => m.host.querySelector("[data-focus-machine=acme]"), "the marked acme column");
    unmountView();
  });

  it("scrolls the content pane so the Keys section sits at its top, once loaded", async () => {
    const proto = (globalThis.window as unknown as { Element: { prototype: { getBoundingClientRect: () => object } } }).Element.prototype;
    const orig = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function (this: Element) {
      const top = this.getAttribute("data-testid") === "pack-keys" ? 400 : this.getAttribute("data-testid") === "pane" ? 100 : 0;
      return { top, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: top };
    };
    // linkedom has no layout or computed style: stub the pane as the one vertical scroller.
    const g = globalThis as unknown as { getComputedStyle: unknown };
    const origStyle = g.getComputedStyle;
    g.getComputedStyle = (n: Element) => ({ overflowY: n.getAttribute("data-testid") === "pane" ? "auto" : "visible", overflowX: "visible" });
    const f = await fakeApi();
    const m = await mountView(
      <div data-testid="pane" ref={(el) => {
          if (el && !("scrollTop" in el)) Object.defineProperty(el, "scrollTop", { value: 0, writable: true });
        }}>
        <PackPage />
      </div>,
      { hash: "#/pack?section=keys&machine=acme", api: f.api },
    );
    const pane = m.host.querySelector("[data-testid=pane]") as HTMLElement;
    await waitFor(() => pane.scrollTop === 292, () => `scrollTop ${pane.scrollTop}`);
    proto.getBoundingClientRect = orig;
    g.getComputedStyle = origStyle;
    unmountView();
  });

  it("falls back to the document scroller when no pane scrolls, leaving room for the page header", async () => {
    const proto = (globalThis.window as unknown as { Element: { prototype: { getBoundingClientRect: () => object } } }).Element.prototype;
    const orig = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function (this: Element) {
      const top = this.getAttribute("data-testid") === "pack-keys" ? 500 : 0;
      return { top, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: top };
    };
    const g = globalThis as unknown as { getComputedStyle: unknown };
    const origStyle = g.getComputedStyle;
    g.getComputedStyle = () => ({ overflowY: "visible", overflowX: "visible" });
    const scroller = { scrollTop: 0 };
    Object.defineProperty(document, "scrollingElement", { value: scroller, configurable: true });
    const f = await fakeApi();
    await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
    await waitFor(() => scroller.scrollTop === 436, () => `scrollTop ${scroller.scrollTop}`);
    proto.getBoundingClientRect = orig;
    g.getComputedStyle = origStyle;
    unmountView();
  });

  it("seals the key to the machine's public key, sends only the sealed text with the command id the seal binds to, and clears the field", async () => {
    const f = await fakeApi();
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
    const input = await openEditor(m.host);
    await type(input, SECRET);
    await waitFor(
      () => !sendBtn(m.host).disabled,
      () => text(m.host).slice(-400),
    );
    await click(sendBtn(m.host));
    await waitFor(() => f.calls.command.length === 1, `the command to be sent: ${text(m.host)}`);
    await waitText(m.host, /Saved\./);
    const { path, body } = f.calls.command[0]!;
    assert.equal(path.id, "acme");
    assert.equal(body.kind, "key.set");
    assert.deepEqual(body.args, { slot: "anthropic" });
    assert.match(body.id ?? "", /^c-/);
    assert.ok(!JSON.stringify(f.calls.command).includes(SECRET), "the key value is not in the request");
    const opened = await unseal(f.pair.privateKeyPkcs8, body.sealed ?? "", { hostId: "acme", cmdId: body.id ?? "", slot: "anthropic" });
    assert.equal(opened.key, SECRET);
    assert.equal((m.host.querySelector("input[type=password]") as HTMLInputElement).value, "", "the field is cleared after saving");
    assert.ok(!text(m.host).includes(SECRET));
  });

  it("shows a cell per machine and says why a machine without a public key cannot take a key", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: (await fakeApi({ noKey: true })).api });
    await waitText(m.host, /can't take keys \(update its workerd\)/);
    assert.equal(row(m.host)?.tagName, "DIV", "a machine that cannot take keys is a plain row");
    unmountView();
    const ok = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: (await fakeApi()).api });
    await waitFor(() => ok.host.querySelector("[data-testid=keys-cell-chat-anthropic-acme]")?.textContent === "Needs a key", "the Needs a key cell");
  });

  it("never seals to a machine whose new key is not acknowledged, and acknowledges it after a confirm-free click, then reloads", async () => {
    const f = await fakeApi({ changed: true });
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
    await waitText(m.host, new RegExp(await keyFingerprint(f.pair.publicKey)));
    assert.equal(row(m.host)?.tagName, "DIV");
    await click(await waitFor(() => btn(m.host, /it's expected/i), "the It's expected button"));
    await waitFor(() => f.calls.ack.length === 1, "the acknowledgement");
    assert.deepEqual(f.calls.ack, [{ path: { id: "acme" }, body: { fingerprint: await keyFingerprint(f.pair.publicKey) } }]);
  });

  it("words a timed-out send as unknown, keeps the value for a retry and offers Remove only for a Pack key", async () => {
    const f = await fakeApi({ commandOk: false });
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
    await type(await openEditor(m.host), SECRET);
    await waitFor(() => !sendBtn(m.host).disabled, "the Send button to enable");
    await click(sendBtn(m.host));
    await waitText(m.host, /No answer in time\. The key may or may not have been saved\./);
    assert.ok(btn(m.host, /^retry$/i), "a timeout offers Retry");
    assert.equal(btn(m.host, /remove from acme/i), undefined);
    unmountView();
    const set = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: (await fakeApi({ set: true })).api });
    await openEditor(set.host);
    await waitFor(() => btn(set.host, /remove from acme/i), "Remove from acme");
  });

  it("is off while the hub is down", async () => {
    const connection = createConnectionStore();
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: (await fakeApi()).api, connection });
    await type(await openEditor(m.host), SECRET);
    await waitFor(() => !sendBtn(m.host).disabled, "the Send button to enable");
    connection.report("fail");
    await waitFor(() => sendBtn(m.host).disabled, "the Send button to disable");
  });
});
