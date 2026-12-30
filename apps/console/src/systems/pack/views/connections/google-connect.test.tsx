import { button, mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

import { generateMachineKeyPair, V1ClientError } from "@wolfpack/client/browser";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { GoogleConnect } = await import("./google-connect.tsx");
const { WolfPage } = await import("../wolves.tsx");

const stored = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) },
});
afterEach(unmountView);

const ID = "123456-example.apps.googleusercontent.com";
const SECRET = "not-a-real-secret-123";

const click = async (el: Element | null | undefined) => {
  assert.ok(el, "element to click");
  await act(async () => {
    (el as HTMLElement).click();
    await tick();
  });
};
const type = async (el: Element | null, value: string) => {
  assert.ok(el, "field to type in");
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
    await tick();
  });
};

function fakeApi() {
  const calls = { saved: [] as unknown[], gets: 0, create: [] as { body: Record<string, string> }[], start: [] as { path: unknown }[] };
  const fail = { save: false, create: false };
  const googleClient = {
    get: async () => {
      calls.gets++;
      return calls.saved.length && !fail.save ? { set: true, clientId: ID } : { set: false };
    },
    save: async (a: unknown) => {
      calls.saved.push(a);
      if (fail.save) throw new V1ClientError("unavailable", "nope");
      return { set: true, clientId: ID };
    },
  };
  const connections = {
    create: async (a: { body: Record<string, string> }) => {
      calls.create.push(a);
      if (fail.create) throw new V1ClientError("conflict", "this wolf already has a Google connection");
      return { connection: {} };
    },
    startSignIn: async (a: { path: unknown }) => (calls.start.push(a), { connection: {} }),
  };
  return { api: { googleClient, connections }, calls, fail };
}

async function setup() {
  const f = fakeApi();
  const done: string[] = [];
  const m = await mountView(<GoogleConnect wolf="alpha" backHref="#/back" done={(id) => void done.push(id)} />, { hash: "#/", api: f.api, gcTime: 60_000 });
  return { ...m, ...f, done };
}

async function toSecret(host: Element) {
  await click(button(host, /^Continue$/));
  await click(button(host, /^I have them$/));
  await type(host.querySelector('input[type="text"]'), ID);
  await type(host.querySelector('input[type="password"]'), SECRET);
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await tick();
  });
}

const cached = (c: { getQueryCache(): { getAll(): { state: unknown; queryKey: unknown }[] }; getMutationCache(): { getAll(): { state: unknown }[] } }) =>
  JSON.stringify([
    c
      .getQueryCache()
      .getAll()
      .map((q) => [q.queryKey, q.state]),
    c
      .getMutationCache()
      .getAll()
      .map((x) => x.state),
  ]);

describe("GoogleConnect", () => {
  it("saves the client straight to the hub, creates the connection and keeps the secret out of the caches", async () => {
    const f = await setup();
    await toSecret(f.host);
    assert.deepEqual(f.calls.saved, [{ body: { clientId: ID, clientSecret: SECRET } }]);
    assert.ok(f.calls.gets >= 2, "the status is read again after saving");
    assert.equal(f.calls.create.length, 1);
    const { id, service, auth, url } = f.calls.create[0]!.body;
    assert.deepEqual({ service, auth, url }, { service: "google", auth: "oauth", url: "https://www.googleapis.com/?gmail=read&calendar=read" });
    assert.deepEqual(f.done, [id]);
    assert.doesNotMatch(cached(f.queryClient), new RegExp(SECRET));
  });

  it("keeps the secret out of the caches when saving fails", async () => {
    const f = await setup();
    f.fail.save = true;
    await toSecret(f.host);
    assert.match(text(f.host), /were not saved/);
    assert.equal(f.calls.create.length, 0);
    assert.doesNotMatch(cached(f.queryClient), new RegExp(SECRET));
  });

  it("shows why creating failed and retries without asking for the secret again", async () => {
    const f = await setup();
    f.fail.create = true;
    await toSecret(f.host);
    assert.match(text(f.host), /Google was not connected\./);
    assert.equal(f.host.querySelector('input[type="password"]'), null);
    f.fail.create = false;
    await click(button(f.host, /^Try again$/));
    assert.equal(f.calls.saved.length, 1);
    assert.equal(f.done.length, 1);
    assert.doesNotMatch(cached(f.queryClient), new RegExp(SECRET));
  });

  for (const [gmail, calendar] of [
    ["Read and draft", "Add and move events"],
    ["Off", "Read"],
  ] as const)
    it(`creates the exact address for Gmail ${gmail}, Calendar ${calendar}`, async () => {
      const f = await setup();
      const pick = (group: string, label: string) => {
        const set = [...f.host.querySelectorAll("fieldset")].find((s) => s.querySelector("legend")?.textContent === group)!;
        const input = [...set.querySelectorAll("label")].find((l) => l.querySelector("b")?.textContent === label)!.querySelector("input")!;
        input.checked = true;
        return click(input);
      };
      await pick("Gmail", gmail);
      await pick("Calendar", calendar);
      await toSecret(f.host);
      const expected = gmail === "Off" ? "gmail=off&calendar=read" : "gmail=draft&calendar=move";
      assert.equal(f.calls.create[0]?.body.url, `https://www.googleapis.com/?${expected}`);
    });
});

describe("a sign-in the wolf got no Google project for", () => {
  async function failedSignIn(held?: Promise<void>) {
    const pair = await generateMachineKeyPair();
    const at = "2026-01-01T00:00:00.000Z";
    const connection = {
      id: "cn-1",
      wolf: "alpha",
      service: "google",
      name: "Google",
      url: "https://www.googleapis.com/?gmail=read&calendar=off",
      auth: "oauth",
      state: "needs_sign_in",
      keyPending: false,
      updatedAt: at,
      failure: { reason: "address_refused", message: "No Google project is saved on the hub", at },
    };
    const f = fakeApi();
    const api = {
      googleClient: {
        ...f.api.googleClient,
        save: async (a: unknown) => {
          await held;
          return f.api.googleClient.save(a);
        },
      },
      connections: {
        ...f.api.connections,
        list: async () => ({ connections: [connection], wolfKey: { publicKey: pair.publicKey, fingerprint: "0".repeat(16), registeredAt: at } }),
        get: async () => ({ connection, tools: [], total: 0, next: null, capturedAt: null }),
      },
    };
    const m = await mountView(<WolfPage name="alpha" embedded />, { hash: "#/settings?page=wolves&wolf=alpha&connections=cn-1", api });
    return { m, f };
  }

  async function saveAnother(host: Element) {
    await click(button(host, /^Use a different project$/));
    await click(button(host, /^I have them$/));
    await type(host.querySelector('input[type="text"]'), ID);
    await type(host.querySelector('input[type="password"]'), SECRET);
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      await tick(15, { settle: false });
    });
  }

  it("offers to enter the project again, then signs in on the same connection", async () => {
    const { m, f } = await failedSignIn();
    assert.match(text(m.host), /The wolf got no Google project from the hub\./);
    assert.doesNotMatch(text(m.host), /never allowed/);
    await saveAnother(m.host);
    await act(() => tick());
    assert.equal(f.calls.create.length, 0);
    assert.deepEqual(
      f.calls.start.map((s) => s.path),
      [{ name: "alpha", id: "cn-1" }],
    );
    assert.equal(button(m.host, /^I have them$/), undefined);
  });

  it("starts no sign-in when the owner cancels or leaves while the new project is being saved", async () => {
    for (const cancel of [true, false]) {
      let release = () => {};
      const { m, f } = await failedSignIn(new Promise((r) => (release = r)));
      await saveAnother(m.host);
      if (cancel) await click(button(m.host, /^Cancel$/));
      else
        await act(async () => {
          location.hash = "#/settings?page=appearance";
          window.dispatchEvent(new window.Event("hashchange"));
          await tick(15, { settle: false });
        });
      await act(async () => {
        release();
        await tick();
      });
      assert.equal(f.calls.start.length, 0, cancel ? "Cancel" : "left the page");
      unmountView();
    }
  });
});
