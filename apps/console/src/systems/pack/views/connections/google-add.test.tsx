import { button, createConnectionStore, location, mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

import { generateMachineKeyPair, V1ClientError } from "@wolfpack/client/browser";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act } from "react";

const { WolfPage } = await import("../wolves.tsx");

const stored = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) },
});
beforeEach(() => stored.clear());
afterEach(unmountView);

const AT = "2026-01-01T00:00:00.000Z";
const ID = "123456-example.apps.googleusercontent.com";
const SECRET = "not-a-real-secret-123";
const BASE = "#/settings?page=wolves&wolf=alpha";
const wolfKeys = generateMachineKeyPair();

type Row = Record<string, unknown> & { id: string };
const google = (extra: Record<string, unknown> = {}): Row => ({
  id: "cn-g",
  wolf: "alpha",
  service: "google",
  name: "Google",
  url: "https://www.googleapis.com/?gmail=read&calendar=read",
  auth: "oauth",
  state: "needs_sign_in",
  keyPending: false,
  updatedAt: AT,
  ...extra,
});

interface Setup {
  rows?: Row[];
  saved?: boolean;
  local?: boolean;
}

async function setup(route: string, o: Setup = {}) {
  const pair = await wolfKeys;
  const rows: Row[] = [...(o.rows ?? [])];
  const calls = { create: [] as { body: Record<string, string> }[], saved: [] as unknown[] };
  const control = { fail: false, hold: undefined as Promise<void> | undefined, holdSave: undefined as Promise<void> | undefined };
  let set = o.saved ?? false;
  const api = {
    googleClient: {
      get: async () => (set ? { set, clientId: ID } : { set }),
      save: async (a: unknown) => {
        calls.saved.push(a);
        await control.holdSave;
        set = true;
        return { set, clientId: ID };
      },
    },
    connections: {
      list: async () => ({ connections: [...rows], wolfKey: { publicKey: pair.publicKey, fingerprint: "0".repeat(16), registeredAt: AT } }),
      get: async (a: { path: { id: string } }) => ({
        connection: rows.find((r) => r.id === a.path.id),
        tools: [],
        total: 0,
        next: null,
        capturedAt: null,
      }),
      create: async (a: { body: Record<string, string> }) => {
        calls.create.push(a);
        await control.hold;
        if (control.fail) throw new V1ClientError("unavailable", "the hub did not answer");
        rows.push(google({ id: a.body.id, url: a.body.url }));
        return { connection: rows.at(-1) };
      },
      disconnect: async (a: { path: { id: string } }) => {
        rows.splice(
          rows.findIndex((r) => r.id === a.path.id),
          1,
        );
        return { ok: true };
      },
    },
  };
  const connection = createConnectionStore();
  const listeners = new Set<() => void>();
  let authState = { local: o.local ?? false };
  const auth = {
    get: () => authState,
    subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
  };
  const hashes: string[] = [];
  const mount = (hash: string) => mountView(<WolfPage name="alpha" embedded />, { hash, api, connection, auth, gcTime: 60_000 });
  let m = await mount(`${BASE}&${route}`);

  const go = async (hash: string) => {
    await act(async () => {
      location.hash = hash;
      window.dispatchEvent(new window.Event("hashchange"));
      await tick();
    });
  };
  const settle = async (before: string) => {
    if (location.hash !== before) {
      hashes.push(location.hash);
      await go(location.hash);
    }
  };
  const press = async (name: RegExp) => {
    const el = [...m.host.querySelectorAll("a, button")].find((e) => name.test(e.textContent ?? "")) as HTMLElement | undefined;
    assert.ok(el, `${name} in: ${text(m.host)}`);
    const before = location.hash;
    const href = el.getAttribute("href");
    await act(async () => {
      if (href?.startsWith("#")) location.hash = href;
      else el.click();
      await tick();
    });
    await settle(before);
  };
  const fill = async (selector: string, value: string) => {
    const el = m.host.querySelector(selector) as HTMLInputElement;
    assert.ok(el, selector);
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
      el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
      await tick();
    });
  };
  const submit = async () => {
    const before = location.hash;
    await act(async () => {
      m.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      await tick();
    });
    await settle(before);
  };
  return {
    get host() {
      return m.host;
    },
    get queryClient() {
      return m.queryClient;
    },
    rows,
    calls,
    control,
    connection,
    hashes,
    go,
    press,
    fill,
    submit,
    settle,
    reload: async () => {
      unmountView();
      m = await mount(location.hash);
    },
    goLocal: () =>
      act(async () => {
        authState = { local: true };
        for (const fn of listeners) fn();
        await tick();
      }),
  };
}

const order = (host: Element) => [...host.querySelectorAll("button")].map((b) => b.textContent).filter((t) => t === "Sign in" || t === "Disconnect");
const TILE = /Gmail and Google Calendar/;
const heading = (host: Element) => [...host.querySelectorAll("h3")].map((h) => h.textContent).join("|");

describe("adding Google from Connections", () => {
  it("goes from the tile through the steps to the sign-in, never putting the secret anywhere it stays", async () => {
    const f = await setup("connections=add");
    await f.press(TILE);
    assert.match(text(f.host), /Step 1 of 4/);
    await f.press(/^Continue$/);
    assert.match(text(f.host), /Step 2 of 4/);
    await f.press(/^I have them$/);
    await f.fill('input[type="text"]', ID);
    await f.fill('input[type="password"]', SECRET);
    await f.submit();
    assert.deepEqual(f.calls.saved, [{ body: { clientId: ID, clientSecret: SECRET } }]);
    assert.equal(f.calls.create.length, 1);
    const { id, service, auth, url } = f.calls.create[0]!.body;
    assert.deepEqual({ service, auth, url }, { service: "google", auth: "oauth", url: "https://www.googleapis.com/?gmail=read&calendar=read" });
    assert.ok(location.hash.includes(`connections=${id}`), location.hash);
    assert.match(text(f.host), /Step 4 of 4/);
    assert.ok(button(f.host, /^Sign in$/));
    const kept = JSON.stringify([
      f.hashes,
      [...stored],
      f.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => [q.queryKey, q.state]),
      f.queryClient
        .getMutationCache()
        .getAll()
        .map((x) => x.state),
    ]);
    assert.doesNotMatch(kept, new RegExp(SECRET));
    await f.reload();
    assert.match(text(f.host), /Step 4 of 4/);
    assert.doesNotMatch(text(f.host), new RegExp(SECRET));
    await f.press(/^Cancel$/);
    assert.match(text(f.host), /Gmail and Calendar/);
    assert.match(text(f.host), /Needs sign-in/);
  });

  it("goes straight from the choice to the sign-in when a project is saved", async () => {
    const f = await setup("connections=google", { saved: true });
    await f.press(/^Continue$/);
    await f.settle("");
    assert.equal(f.calls.create[0]?.body.url, "https://www.googleapis.com/?gmail=read&calendar=read");
    assert.equal(f.calls.saved.length, 0);
    assert.match(text(f.host), /Step 4 of 4/);
  });

  it("steps back with Back and the browser's Back, restarts at step 1 on reload, and cancels to the list", async () => {
    const f = await setup("connections=add");
    await f.press(TILE);
    const first = location.hash;
    await f.press(/^Continue$/);
    const second = location.hash;
    assert.notEqual(second, first);
    await f.press(/^I have them$/);
    await f.go(second);
    assert.match(text(f.host), /Step 2 of 4/);
    await f.press(/^Back$/);
    assert.match(text(f.host), /Step 1 of 4/);
    await f.press(/^Continue$/);
    await f.press(/^I have them$/);
    await f.reload();
    assert.match(text(f.host), /Step 1 of 4/);
    await f.press(/^Continue$/);
    assert.match(text(f.host), /Step 2 of 4/);
    await f.press(/^Cancel$/);
    assert.match(text(f.host), /No services yet/);
    assert.equal(f.calls.create.length, 0);
  });

  it("stays on the failure after a failed create and retries without the secret", async () => {
    const f = await setup("connections=google", { saved: true });
    f.control.fail = true;
    await f.press(/^Continue$/);
    assert.match(text(f.host), /Google was not connected\./);
    assert.ok(f.host.querySelector('input[type="password"]') === null);
    f.control.fail = false;
    const before = location.hash;
    await f.press(/^Try again$/);
    await f.settle(before);
    assert.match(text(f.host), /Step 4 of 4/);
    assert.equal(f.calls.saved.length, 0);
  });

  it("does not pull the owner back after they cancel while it is connecting", async () => {
    const f = await setup("connections=google", { saved: true });
    let release = () => {};
    f.control.hold = new Promise((r) => (release = r));
    await act(async () => {
      button(f.host, /^Continue$/)!.click();
      await tick(15, { settle: false });
    });
    await act(async () => {
      location.hash = `${BASE}&connections=list`;
      window.dispatchEvent(new window.Event("hashchange"));
      await tick(15, { settle: false });
    });
    await act(async () => {
      release();
      await tick();
    });
    assert.match(location.hash, /connections=list$/);
  });

  it("connects nothing when the owner leaves while the project is being saved", async () => {
    for (const leave of [`${BASE}&connections=add`, `${BASE}&connections=list`, `${BASE}&connections=google&step=project`, "#/settings?page=appearance"]) {
      const f = await setup("connections=google");
      let release = () => {};
      f.control.holdSave = new Promise((r) => (release = r));
      await f.press(/^Continue$/);
      await f.press(/^I have them$/);
      await f.fill('input[type="text"]', ID);
      await f.fill('input[type="password"]', SECRET);
      await act(async () => {
        f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        await tick(15, { settle: false });
      });
      assert.match(text(f.host), /If you leave now, no sign-in starts\. Your project may still be saved\./);
      await act(async () => {
        location.hash = leave;
        window.dispatchEvent(new window.Event("hashchange"));
        await tick(15, { settle: false });
      });
      await act(async () => {
        release();
        await tick();
      });
      assert.equal(f.calls.create.length, 0, leave);
      assert.equal(location.hash, leave);
      unmountView();
    }
  });

  it("has Cancel in the header at step 4, and the sign-in above Disconnect", async () => {
    const slot = document.body.appendChild(document.createElement("div"));
    slot.dataset.slot = "settings-actions";
    document.body.dataset.settingsPage = "";
    try {
      const f = await setup("connections=cn-g&new=1", { rows: [google()] });
      assert.match(text(f.host), /Step 4 of 4/);
      assert.equal(slot.textContent, "Cancel");
      assert.equal(button(f.host, /^Cancel$/), undefined);
      assert.deepEqual(order(f.host), ["Sign in", "Disconnect"]);
      unmountView();
      const later = await setup("connections=cn-g", { rows: [google()] });
      assert.equal(slot.textContent, "");
      assert.deepEqual(order(later.host), ["Disconnect", "Sign in"]);
    } finally {
      slot.remove();
      delete document.body.dataset.settingsPage;
    }
  });

  it("leads to the Google connection the wolf already has", async () => {
    const f = await setup("connections=add", { rows: [google()] });
    await f.press(TILE);
    assert.match(location.hash, /connections=cn-g$/);
    await f.go(`${BASE}&connections=google`);
    assert.match(text(f.host), /alpha already has a Google connection\./);
    assert.equal(button(f.host, /^Continue$/), undefined);
  });

  it("says Google is disconnecting and offers no new one", async () => {
    const f = await setup("connections=add", { rows: [google({ state: "disconnecting" })] });
    assert.match(text(f.host), /Disconnecting\. You can add it again when that is done\./);
    await f.go(`${BASE}&connections=google`);
    assert.match(text(f.host), /Google is still disconnecting/);
    assert.equal(button(f.host, /^Continue$/), undefined);
  });

  it("offers the choice again after a disconnect, with the saved project", async () => {
    const f = await setup("connections=cn-g", { rows: [google()], saved: true });
    await f.press(/^Disconnect$/);
    await f.press(/^Confirm: disconnect Google$/);
    await f.press(/Add service/);
    await f.press(TILE);
    assert.match(text(f.host), /What may alpha do\?/);
    assert.match(text(f.host), /Your Google project is saved/);
  });

  it("asks for a hub before anything is made at Google, also when that is learned late", async () => {
    const f = await setup("connections=google");
    assert.doesNotMatch(text(f.host), /needs a Wolfpack hub/);
    await f.goLocal();
    assert.match(text(f.host), /Google needs a Wolfpack hub/);
    assert.equal(button(f.host, /^Continue$/), undefined);
    assert.doesNotMatch(heading(f.host), /What may/);
  });

  it("can be read but not submitted while offline, keeping what was typed", async () => {
    const f = await setup("connections=google");
    await f.press(/^Continue$/);
    await f.press(/^I have them$/);
    await f.fill('input[type="text"]', ID);
    await act(async () => {
      f.connection.report("fail");
      await tick();
    });
    assert.match(text(f.host), /nothing can be saved right now/);
    assert.equal((f.host.querySelector('input[type="text"]') as HTMLInputElement).value, ID);
    assert.equal(button(f.host, /^Continue$/)!.disabled, true);
  });
});
