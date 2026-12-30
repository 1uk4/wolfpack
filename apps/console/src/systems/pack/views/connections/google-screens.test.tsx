import { button, mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

import { generateMachineKeyPair } from "@wolfpack/client/browser";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WolfPage } = await import("../wolves.tsx");

const stored = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) },
});
afterEach(unmountView);

const AT = "2026-01-01T00:00:00.000Z";
const URL_DRAFT = "https://www.googleapis.com/?gmail=draft&calendar=read";
const scope = (n: string) => `https://www.googleapis.com/auth/${n}`;
const ASKED = [scope("gmail.readonly"), scope("gmail.drafts")];
const wolfKeys = generateMachineKeyPair();

const click = async (el: Element | null | undefined) => {
  assert.ok(el, "element to click");
  await act(async () => {
    (el as HTMLElement).click();
    await tick();
  });
};

async function setup(over: Record<string, unknown> = {}, tools: string[] = []) {
  const pair = await wolfKeys;
  const calls = { disconnect: [] as { query?: unknown }[], rules: [] as unknown[] };
  const connection = {
    id: "cn-1",
    wolf: "alpha",
    service: "google",
    name: "Google",
    url: URL_DRAFT,
    auth: "oauth",
    state: "connected",
    keyPending: false,
    updatedAt: AT,
    ...over,
  };
  const listed = tools.map((name) => ({ name, description: `Does ${name}`, hash: `sha256:${name}`, schemaBytes: 10, mode: "off", status: "off" }));
  const api = {
    connections: {
      list: async () => ({ connections: [connection], wolfKey: { publicKey: pair.publicKey, fingerprint: "0".repeat(16), registeredAt: AT } }),
      get: async () => ({ connection, tools: listed, total: listed.length, next: null, capturedAt: listed.length ? AT : null }),
      disconnect: async (a: { query?: unknown }) => (calls.disconnect.push(a), { connection }),
      setRules: async (a: unknown) => (calls.rules.push(a), { ok: true }),
    },
  };
  const m = await mountView(<WolfPage name="alpha" embedded />, { hash: "#/settings?page=wolves&wolf=alpha&connections=cn-1", api });
  return { ...m, calls };
}

const refused = (granted: string[] | undefined, over: Record<string, unknown> = {}) => ({
  state: "needs_sign_in",
  failure: { reason: "wrong_permissions", at: AT, permissions: { requested: ASKED, ...(granted ? { granted } : {}) } },
  ...over,
});
const EARLIER = /Your earlier sign-in still works and nothing changed\. Removing the access at Google also ends it\./;
const permissionsLink = (host: Element) => host.querySelector('a[href="https://myaccount.google.com/permissions"]');

describe("Google sign-in screen", () => {
  it("names the permissions that were not granted and asks to leave every box ticked", async () => {
    const f = await setup(refused([scope("gmail.readonly")]));
    assert.match(text(f.host), /Not granted: gmail\.drafts/);
    assert.match(text(f.host), /Sign in again and leave every box ticked\./);
    assert.doesNotMatch(text(f.host), /Granted but not asked for/);
    assert.equal(permissionsLink(f.host), null);
    assert.doesNotMatch(text(f.host), EARLIER);
  });

  it("names extra permissions as plain text and warns what removing access at Google does", async () => {
    const f = await setup(refused([...ASKED, "https://evil.example/<a href=x>"]));
    assert.match(text(f.host), /Granted but not asked for: https:\/\/evil\.example\/<a href=x>/);
    assert.doesNotMatch(text(f.host), /Not granted:/);
    assert.equal(f.host.querySelector('a[href="x"], a[href^="https://evil"]'), null);
    assert.ok(permissionsLink(f.host));
    assert.match(text(f.host), /Removing the access there also signs out this wolf and other wolves that use the same Google project\./);
  });

  it("says when Google listed nothing, and that an older sign-in still works only when it does", async () => {
    const f = await setup(refused(undefined, { state: "connected" }));
    assert.match(text(f.host), /Google did not list what it granted\./);
    assert.match(text(f.host), EARLIER);
  });

  it("offers Sign in with Google", async () => {
    const signIn = {
      attemptId: "ch-1",
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=x",
      issuer: "https://accounts.google.com",
      tokenOrigin: "https://oauth2.googleapis.com",
      expiresAt: "2999-01-01T00:00:00.000Z",
    };
    const f = await setup({ state: "needs_sign_in", signIn });
    const link = [...f.host.querySelectorAll("a")].find((a) => a.textContent === "Sign in with Google ↗");
    assert.equal(link?.getAttribute("href"), signIn.authorizeUrl);
    assert.match(text(f.host), /allow everything it asks for/);
    assert.doesNotMatch(text(f.host), /The service chose it/);
  });

  it("leaves another service's permission failure as it was", async () => {
    const f = await setup(refused([], { service: "other", url: "https://tools.example.com/mcp", name: "tools.example.com" }));
    assert.match(text(f.host), /The service did not grant the permissions that are needed\./);
    assert.doesNotMatch(text(f.host), /Google|Not granted/);
  });
});
