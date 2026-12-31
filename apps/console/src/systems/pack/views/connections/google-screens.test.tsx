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
  it("offers to enter the Client ID and Secret again when Google did not accept them", async () => {
    const message = "the sign-in server refused the token request (invalid_client)";
    const f = await setup({ state: "needs_sign_in", failure: { reason: "sign_in_refused", message, at: AT } });
    assert.match(text(f.host), /Google did not accept the Client ID or Secret\. Both must come from the same client/);
    assert.ok(!button(f.host, /^Sign in again$/));
    await act(async () => void (button(f.host, /^Enter the Client ID and Secret again$/)!.click(), await tick()));
    assert.match(text(f.host), /Copy two things from Google/);
  });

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
    assert.ok(f.host.querySelector('a[href="x"], a[href^="https://evil"]') === null);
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

  it("offers no Google button for a page that is not Google's", async () => {
    for (const authorizeUrl of ["https://accounts.google.com.example.com/a", "https://example.com/a", "https://someone@accounts.google.com/a"]) {
      const signIn = {
        attemptId: "ch-1",
        authorizeUrl,
        issuer: "https://accounts.google.com",
        tokenOrigin: "https://oauth2.googleapis.com",
        expiresAt: "2999-01-01T00:00:00.000Z",
      };
      const f = await setup({ state: "needs_sign_in", signIn });
      assert.match(text(f.host), /not a safe address/, authorizeUrl);
      assert.equal(
        [...f.host.querySelectorAll("a")].find((a) => a.getAttribute("href") === authorizeUrl),
        undefined,
      );
      unmountView();
    }
  });

  it("leaves another service's permission failure as it was", async () => {
    const f = await setup(refused([], { service: "other", url: "https://tools.example.com/mcp", name: "tools.example.com" }));
    assert.match(text(f.host), /The service did not grant the permissions that are needed\./);
    assert.doesNotMatch(text(f.host), /Google|Not granted/);
  });
});

const NAMES = [
  "search_messages",
  "read_message",
  "read_thread",
  "list_drafts",
  "create_draft",
  "update_draft",
  "list_events",
  "get_event",
  "add_event",
  "update_event",
  "invite_people",
  "delete_event",
];
const allow = (host: Element, label: string) =>
  [...host.querySelectorAll(`[role="group"][aria-label="${label}"] button`)].find((b) => b.textContent === "Allow") as HTMLButtonElement | undefined;

const askFirst = (host: Element, label: string) =>
  [...host.querySelectorAll(`[role="group"][aria-label="${label}"] button`)].find((b) => b.textContent === "Ask first") as HTMLButtonElement | undefined;

describe("Google service screen", () => {
  it("summarises the chosen access and groups the tools under Gmail and Calendar", async () => {
    const f = await setup({}, NAMES);
    assert.match(text(f.host), /Gmail: read and draft\. Calendar: read\./);
    assert.match(text(f.host), /To change this access, disconnect Google and connect it again\./);
    const headings = [...f.host.querySelectorAll("h2, h3, h4")].map((h) => h.textContent);
    assert.ok(headings.includes("Gmail") && headings.includes("Calendar"), headings.join());
    await click(allow(f.host, "Search email"));
    assert.equal(f.calls.rules.length, 1);
  });

  it("never offers to turn on sending, inviting or anything outside the chosen access", async () => {
    const f = await setup({}, NAMES);
    for (const row of ["Send email", "Reply to email", "Forward email"])
      assert.match(text(f.host), new RegExp(`${row}.{0,40}Never possible with this connection`));
    assert.ok(f.host.querySelector('[aria-label="Send email"], [aria-label="Reply to email"], [aria-label="Forward email"]') === null);
    assert.equal(allow(f.host, "Invite people to events")?.disabled, true);
    assert.equal(askFirst(f.host, "Invite people to events")?.disabled, true);
    assert.equal(allow(f.host, "Add events")?.disabled, true);
    assert.equal(allow(f.host, "Delete events")?.disabled, true);
    assert.equal(allow(f.host, "Write email drafts")?.disabled, false);
  });

  it("lets inviting and deleting be set to ask first or off, never to allow, when events may be changed", async () => {
    const f = await setup({ url: "https://www.googleapis.com/?gmail=off&calendar=move" }, NAMES);
    for (const row of ["Invite people to events", "Delete events"]) {
      assert.equal(allow(f.host, row)?.disabled, true, row);
      assert.equal(askFirst(f.host, row)?.disabled, false, row);
    }
    assert.match(text(f.host), /always asks you first/i);
    assert.equal(allow(f.host, "Search email")?.disabled, true);
  });

  const disconnect = async (over: Record<string, unknown>, tick_ = false) => {
    const f = await setup(over);
    await click(button(f.host, /^Disconnect$/));
    const box = f.host.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    const before = text(f.host);
    if (tick_ && box) {
      box.checked = true;
      await click(box);
    }
    const after = text(f.host);
    await click(button(f.host, /^Confirm: disconnect/));
    return { box, before, after, sent: f.calls.disconnect };
  };

  it("leaves the revoke box unticked when other wolves share Google, and keeps their access", async () => {
    const r = await disconnect({ googleShared: true });
    assert.ok(r.box);
    assert.equal(Boolean(r.box.checked), false);
    assert.match(r.before, /Also revoke \(signs out your other wolves\)/);
    assert.match(r.before, /Access at Google stays\. You can remove it on Google's permissions page\./);
    assert.equal(r.sent[0]!.query, undefined);
  });

  it("sends revokeAll when the box is ticked", async () => {
    const r = await disconnect({ googleShared: true }, true);
    assert.match(r.after, /The access is revoked at Google, and your other wolves are signed out\./);
    assert.deepEqual(r.sent[0]!.query, { revokeAll: "1" });
  });

  it("says the access is revoked at Google when no other wolf shares it", async () => {
    const r = await disconnect({});
    assert.equal(r.box, null);
    assert.match(r.before, /The access is revoked at Google\./);
    assert.equal(r.sent[0]!.query, undefined);
  });

  it("claims no revoke when there is no sign-in to revoke", async () => {
    for (const over of [{ state: "needs_sign_in" }, { state: "off" }, { state: "needs_sign_in", googleShared: true }]) {
      const r = await disconnect(over);
      assert.doesNotMatch(r.before, /is revoked at Google/, JSON.stringify(over));
      assert.match(r.before, /This wolf is not signed in to Google, so there is nothing to revoke\./);
      assert.equal(r.box, null);
      unmountView();
    }
    const f = await setup({ state: "needs_sign_in" }, NAMES);
    await click(button(f.host, /^Disconnect$/));
    assert.match(text(f.host), /The access is revoked at Google\./, "a sign-in that ran out is still revoked");
  });

  it("disconnects another service as before", async () => {
    const r = await disconnect({ service: "other", url: "https://tools.example.com/mcp", name: "tools.example.com" });
    assert.equal(r.box, null);
    assert.doesNotMatch(r.before, /Google/);
    assert.match(r.before, /Ending the access at the service is the sure way\./);
  });
});

describe("the Google states in the design catalogue", () => {
  it("never reach the hub", async () => {
    const { GoogleServiceDemo } = await import("./google-service-demo.tsx");
    const m = await mountView(<GoogleServiceDemo />, { hash: "#/design", api: {} });
    assert.match(text(m.host), /Gmail: read and draft\. Calendar: add and move events\./);
    await click(button(m.host, /^Disconnect$/));
    assert.match(text(m.host), /The access is revoked at Google\./);
  });
});
