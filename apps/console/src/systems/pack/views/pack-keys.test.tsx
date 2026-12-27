import { createConnectionStore, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError, generateMachineKeyPair, keyFingerprint, unseal } from "@wolfpack/client/browser";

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
const field = (host: Element, name: string) => host.querySelector(`input[aria-label='${name} key']`) as HTMLInputElement;
const saveBtn = (host: Element, card: string) => btn(host.querySelector(`[data-testid=provider-card-${card}]`)!, /^save$|checking/i);
const tickBox = (host: Element, card: string, label: RegExp) =>
  [...host.querySelectorAll(`[data-testid=provider-card-${card}] label`)]
    .find((l) => label.test(l.textContent ?? ""))!
    .querySelector("input") as HTMLInputElement;
/** The DOM here does not flip a box on click: set it, then click. */
const untick = (host: Element, label: RegExp) => {
  const box = tickBox(host, "anthropic", label);
  box.checked = false;
  return click(box);
};
const waitText = (host: Element, re: RegExp) => waitFor(() => re.test(text(host)), `text ${re}`);
/** The key box is controlled: set it through the native setter so React sees the input event. */
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set;
    if (set) set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });

async function fakeApi(
  over: {
    changed?: boolean;
    noKey?: boolean;
    failUses?: boolean;
    commandOk?: boolean;
    set?: boolean;
  } = {},
) {
  const pair = await generateMachineKeyPair();
  const hubUses: Record<string, Record<string, boolean>> = {};
  const calls = {
    uses: [] as { body: { provider: string; uses: Record<string, boolean> } }[],
    ack: [] as { path: { id: string }; body: { fingerprint: string } }[],
    command: [] as {
      path: { id: string };
      body: {
        kind: string;
        args?: { slot: string };
        sealed?: string;
        id?: string;
      };
    }[],
  };
  const api = {
    pack: {
      keyUses: async () => ({ uses: hubUses }),
      setKeyUses: async (a: (typeof calls.uses)[number]) => {
        calls.uses.push(a);
        if (over.failUses) throw new Error("hub says no");
        hubUses[a.body.provider] = { ...hubUses[a.body.provider], ...a.body.uses };
        return { ok: true, uses: { [a.body.provider]: a.body.uses }, machines: {} };
      },
    },
    machines: {
      list: async () => ({
        revision: 1,
        etag: "e.1",
        machines: [
          {
            name: "acme",
            link: "online",
            channel: "stable",
            roles: ["worker"],
          },
        ],
      }),
      keys: async () => ({
        keys: [{ name: "anthropic", set: over.set === true }],
        ...(over.noKey
          ? {}
          : {
              machineKey: {
                publicKey: pair.publicKey,
                fingerprint: await keyFingerprint(pair.publicKey),
                changed: over.changed === true,
              },
            }),
      }),
      command: async (a: (typeof calls.command)[number]) => {
        calls.command.push(a);
        return {
          id: a.body.id ?? "c",
          ok: over.commandOk !== false,
          ...(over.commandOk === false ? { code: "timeout" } : {}),
        };
      },
      ackKey: async (a: (typeof calls.ack)[number]) => {
        calls.ack.push(a);
        return { ok: true };
      },
    },
    presence: {
      get: async () => ({
        machines: [
          {
            id: "acme",
            machine: "acme",
            link: "online",
            at: 1,
            ageS: 4,
            versions: {},
            entries: [
              { kind: "workerd", id: "w", keys: [{ slot: "anthropic", present: over.set === true, ...(over.set === true ? { source: "pack" } : {}) }] },
            ],
          },
        ],
        wolves: [],
        consoles: [],
        hub: {},
      }),
    },
  };
  return { api, calls, pair };
}

const { FirstRunGate } = await import("./first-run-key.tsx");

const localRow = (over: { set?: boolean; needed?: boolean } = {}) => ({
  slot: "anthropic",
  provider: "anthropic",
  name: "Anthropic",
  capabilities: ["chat", "memory"],
  keyUrl: "https://console.anthropic.com/settings/keys",
  hint: "",
  set: over.set === true,
  source: over.set ? ("file" as const) : ("none" as const),
  needed: over.needed !== false,
});
function localApi(over: { set?: boolean; reject?: string; failUses?: boolean; off?: boolean; listFailsAfterFirst?: boolean } = {}) {
  let lists = 0;
  const calls = {
    set: [] as { path: { slot: string }; body: { key?: string; uses?: Record<string, boolean> } }[],
  };
  let set = over.set === true;
  let uses: Record<string, boolean> = over.off ? { chat: false, memory: false } : {};
  const api = {
    localKeys: {
      list: async () => {
        if (over.listFailsAfterFirst && lists++ > 0) throw new V1ClientError("unavailable", "bad gateway", undefined, undefined, 502);
        return { local: true, keys: [{ ...localRow({ set }), uses }] };
      },
      set: async (a: (typeof calls.set)[number]) => {
        calls.set.push(a);
        if (a.body.uses && over.failUses) throw new Error("wolfd says no");
        if (a.body.uses) uses = { ...uses, ...a.body.uses };
        if (a.body.uses) return { ok: true, slot: a.path.slot, set };
        if (over.reject) return { ok: false, kind: "rejected", reason: over.reject };
        set = true;
        return { ok: true, slot: a.path.slot, set: true };
      },
      remove: async () => ({ ok: true, slot: "anthropic", set: false }),
    },
  };
  return { api, calls };
}
const typeAndSave = async (host: Element, card: string, name: string) => {
  await type(field(host, name), SECRET);
  await waitFor(() => !saveBtn(host, card).disabled, "Save to enable");
  await click(saveBtn(host, card));
};

describe("Pack keys: provider cards on a hub", () => {
  it("shows one card per registry provider with every use ticked, and unticking a use sticks", async () => {
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: (await fakeApi()).api,
    });
    await waitFor(() => m.host.querySelector("[data-testid=provider-card-anthropic]"), "the Anthropic card");
    assert.ok(m.host.querySelector("[data-testid=provider-card-deepgram]"));
    assert.ok(m.host.querySelector("[data-testid=provider-card-anthropic] svg[data-provider-logo=anthropic]"), "the card shows the provider logo");
    assert.equal(tickBox(m.host, "anthropic", /chat/i).checked, true);
    assert.equal(tickBox(m.host, "anthropic", /memory/i).checked, true);
    assert.ok(m.host.querySelector("[data-testid=keys-target-acme]"), "the machines list is shown on a hub");
    const memory = tickBox(m.host, "anthropic", /memory/i);
    memory.checked = false; // the DOM here does not flip a box on click
    await click(memory);
    assert.equal(tickBox(m.host, "anthropic", /memory/i).checked, false);
    assert.equal(tickBox(m.host, "anthropic", /chat/i).checked, true);
  });

  it("marks the machine named in the link's machine parameter", async () => {
    const f = await fakeApi();
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys&machine=acme", api: f.api });
    await waitFor(() => m.host.querySelector("[data-focus-machine=acme]"), "the marked acme row");
    unmountView();
  });

  it("sends an untick to the hub, and puts the box back with the error when the save fails", async () => {
    const f = await fakeApi();
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
    await waitFor(() => m.host.querySelector("[data-testid=provider-card-anthropic]"), "the Anthropic card");
    await untick(m.host, /memory/i);
    await waitFor(() => f.calls.uses.length === 1, "the use change");
    assert.deepEqual(f.calls.uses[0]!.body, { provider: "anthropic", uses: { memory: false } });
    unmountView();
    const bad = await fakeApi({ failUses: true });
    const b = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: bad.api });
    await waitFor(() => b.host.querySelector("[data-testid=provider-card-anthropic]"), "the Anthropic card");
    await untick(b.host, /chat/i);
    await waitText(b.host, /hub says no/);
    assert.equal(tickBox(b.host, "anthropic", /chat/i).checked, true);
  });

  it("seals the key to the machine's public key, sends only the sealed text with the command id the seal binds to, and clears the field", async () => {
    const f = await fakeApi();
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: f.api,
    });
    await waitFor(() => field(m.host, "Anthropic"), "the key field");
    await typeAndSave(m.host, "anthropic", "Anthropic");
    await waitFor(() => f.calls.command.length === 1, `the command to be sent: ${text(m.host)}`);
    await waitText(m.host, /Saved\./);
    const { path, body } = f.calls.command[0]!;
    assert.equal(path.id, "acme");
    assert.equal(body.kind, "key.set");
    assert.deepEqual(body.args, { slot: "anthropic" });
    assert.match(body.id ?? "", /^c-/);
    assert.ok(!JSON.stringify(f.calls.command).includes(SECRET), "the key value is not in the request");
    const opened = await unseal(f.pair.privateKeyPkcs8, body.sealed ?? "", {
      hostId: "acme",
      cmdId: body.id ?? "",
      slot: "anthropic",
    });
    assert.equal(opened.key, SECRET);
    assert.equal(field(m.host, "Anthropic").value, "", "the field is cleared after saving");
    assert.ok(!text(m.host).includes(SECRET));
  });

  it("says why a machine without a public key cannot take a key, and disables it", async () => {
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: (await fakeApi({ noKey: true })).api,
    });
    await waitText(m.host, /can't take keys \(update its workerd\)/);
    assert.equal((m.host.querySelector("[data-testid=provider-card-anthropic] [data-testid=keys-target-acme] input") as HTMLInputElement).disabled, true);
  });

  it("never seals to a machine whose new key is not acknowledged, and acknowledges it after a confirm-free click", async () => {
    const f = await fakeApi({ changed: true });
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: f.api,
    });
    await waitText(m.host, new RegExp(await keyFingerprint(f.pair.publicKey)));
    await waitText(m.host, /its key changed/);
    await click(await waitFor(() => btn(m.host, /accept new key/i), "the Accept new key button"));
    await waitFor(() => f.calls.ack.length === 1, "the acknowledgement");
    assert.deepEqual(f.calls.ack, [
      {
        path: { id: "acme" },
        body: { fingerprint: await keyFingerprint(f.pair.publicKey) },
      },
    ]);
  });

  it("words a timed-out send as unknown and offers Remove only for a Pack key", async () => {
    const f = await fakeApi({ commandOk: false });
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: f.api,
    });
    await waitFor(() => field(m.host, "Anthropic"), "the key field");
    await typeAndSave(m.host, "anthropic", "Anthropic");
    await waitText(m.host, /No answer in time\. The key may or may not have been saved\./);
    assert.equal(btn(m.host, /remove from acme/i), undefined);
    unmountView();
    const set = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: (await fakeApi({ set: true })).api,
    });
    await waitFor(() => btn(set.host, /remove from acme/i), "Remove from acme");
  });

  it("turns Save off while the hub is down", async () => {
    const connection = createConnectionStore();
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: (await fakeApi()).api,
      connection,
    });
    await waitFor(() => field(m.host, "Anthropic"), "the key field");
    await type(field(m.host, "Anthropic"), SECRET);
    await waitFor(() => !saveBtn(m.host, "anthropic").disabled, "Save to enable");
    connection.report("fail");
    await waitFor(() => saveBtn(m.host, "anthropic").disabled, "Save to disable");
  });

  it("section=devices opens the same keys and devices view", async () => {
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=devices",
      api: (await fakeApi()).api,
    });
    await waitFor(() => m.host.querySelector("[data-testid=provider-card-anthropic]"), "the Anthropic card");
    assert.ok(m.host.querySelector("[data-testid=pack-devices]"));
  });
});

describe("Pack keys: a local pack (no hub)", () => {
  it("shows cards without a machine list, saves through the local route and clears the field", async () => {
    const f = localApi();
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: f.api,
    });
    await waitFor(() => field(m.host, "Anthropic"), "the key field");
    assert.equal(m.host.querySelector("[data-testid=keys-target-acme]"), null);
    assert.match(text(m.host), /Saved on this computer only/);
    assert.match(text(m.host.querySelector("[data-testid=provider-status-anthropic]")!), /Not set/);
    await typeAndSave(m.host, "anthropic", "Anthropic");
    await waitFor(() => f.calls.set.length === 1, "the local save");
    assert.deepEqual(f.calls.set[0], {
      path: { slot: "anthropic" },
      body: { key: SECRET },
    });
    await waitFor(() => /Set/.test(text(m.host.querySelector("[data-testid=provider-status-anthropic]")!)), "the Set badge");
    assert.equal(field(m.host, "Anthropic").value, "");
    assert.ok(!text(m.host).includes(SECRET));
  });

  it("starts from the slot's saved uses, sends an untick to the local route, and rolls back on failure", async () => {
    const off = localApi({ off: true });
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: off.api });
    await waitFor(() => field(m.host, "Anthropic"), "the key field");
    assert.equal(tickBox(m.host, "anthropic", /chat/i).checked, false);
    unmountView();
    const f = localApi();
    const m2 = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
    await waitFor(() => field(m2.host, "Anthropic"), "the key field");
    await untick(m2.host, /memory/i);
    await waitFor(() => f.calls.set.length === 1, "the use change");
    assert.deepEqual(f.calls.set[0], { path: { slot: "anthropic" }, body: { uses: { memory: false } } });
    assert.ok(!/Not saved/.test(text(m2.host)), "a uses-only save on a pack with no key (set: false) shows no error");
    unmountView();
    const bad = localApi({ failUses: true });
    const m3 = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: bad.api });
    await waitFor(() => field(m3.host, "Anthropic"), "the key field");
    await untick(m3.host, /chat/i);
    await waitText(m3.host, /wolfd says no/);
    assert.equal(tickBox(m3.host, "anthropic", /chat/i).checked, true);
  });

  it("keeps saving ticks to the local route when a refresh of the key list fails, with no 'Not saved' line", async () => {
    const f = localApi({ listFailsAfterFirst: true });
    const hubCalls: string[] = [];
    const api = { ...f.api, pack: { keyUses: async () => (hubCalls.push("get"), {}), setKeyUses: async () => (hubCalls.push("put"), {}) } };
    const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api });
    await waitFor(() => field(m.host, "Anthropic"), "the key field");
    await untick(m.host, /memory/i);
    await waitFor(() => f.calls.set.length === 1, "the first use change");
    await untick(m.host, /chat/i);
    await waitFor(() => f.calls.set.length === 2, "the second use change");
    assert.deepEqual(hubCalls, []);
    assert.ok(!/Not saved/.test(text(m.host)));
  });

  it("shows the provider's reason when it rejects the key, and keeps the key out of the page", async () => {
    const m = await mountView(<PackPage />, {
      hash: "#/pack?section=keys",
      api: localApi({ reject: "invalid x-api-key" }).api,
    });
    await waitFor(() => field(m.host, "Anthropic"), "the key field");
    await typeAndSave(m.host, "anthropic", "Anthropic");
    await waitText(m.host, /Anthropic rejected this key: invalid x-api-key\. Not saved\./);
    assert.ok(!text(m.host).includes(SECRET));
  });
});

describe("First-run key page", () => {
  it("shows only while a needed key slot is unset, then goes to the app", async () => {
    const f = localApi();
    const m = await mountView(<FirstRunGate>app body</FirstRunGate>, {
      hash: "#/",
      api: f.api,
    });
    await waitText(m.host, /Paste your API key to start/);
    assert.equal(m.host.querySelector("[data-testid=keys-target-acme]"), null);
    assert.match(text(m.host), /Manage all keys/);
    unmountView();
    const conn = await mountView(<FirstRunGate>app body</FirstRunGate>, { hash: "#/settings?page=connections", api: localApi().api });
    await waitText(conn.host, /app body/);
    assert.ok(!/Paste your API key/.test(text(conn.host)));
    unmountView();
    const again = await mountView(<FirstRunGate>app body</FirstRunGate>, { hash: "#/", api: f.api });
    await waitText(again.host, /Paste your API key to start/);
    await typeAndSave(again.host, "anthropic", "Anthropic");
    await waitText(again.host, /app body/);
    assert.ok(!/Paste your API key/.test(text(m.host)));
    unmountView();
    const set = await mountView(<FirstRunGate>app body</FirstRunGate>, {
      hash: "#/",
      api: localApi({ set: true }).api,
    });
    await waitText(set.host, /app body/);
    unmountView();
    const hub = await mountView(<FirstRunGate>app body</FirstRunGate>, {
      hash: "#/",
      api: (await fakeApi()).api,
    });
    await waitText(hub.host, /app body/);
  });
});
