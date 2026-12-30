import { button, mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

import { generateMachineKeyPair, unseal } from "@wolfpack/client/browser";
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

const HOSTILE = '<img src=x onerror=alert(1)><a href="https://evil.example">click</a>';
const tool = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `Does ${name}`,
  hints: { readOnly: true },
  hash: `sha256:${name.padEnd(20, "0")}`,
  schemaBytes: 10,
  mode: "off",
  status: "off",
  ...extra,
});

async function setup(route: string, tools: unknown[] = []) {
  const pair = await generateMachineKeyPair();
  const calls = { create: [] as { body: Record<string, string> }[], rules: [] as { body: unknown }[] };
  const connection = {
    id: "cn-1",
    wolf: "alpha",
    service: "other",
    name: "tools.example.com",
    url: "https://tools.example.com/mcp",
    keyHeader: "Authorization",
    state: "connected",
    keyPending: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const api = {
    connections: {
      list: async () => ({
        connections: [connection],
        wolfKey: { publicKey: pair.publicKey, fingerprint: "0".repeat(16), registeredAt: "2026-01-01T00:00:00.000Z" },
      }),
      get: async () => ({ connection, tools, total: tools.length, next: null, capturedAt: "2026-01-01T00:00:00.000Z" }),
      create: async (a: { body: Record<string, string> }) => {
        calls.create.push(a);
        return { connection };
      },
      setRules: async (a: { body: unknown }) => {
        calls.rules.push(a);
        return { ok: true };
      },
    },
  };
  const m = await mountView(<WolfPage name="alpha" embedded />, { hash: `#/settings?page=wolves&wolf=alpha&${route}`, api });
  return { ...m, calls, pair };
}

const click = async (el: Element | null | undefined) => {
  assert.ok(el, "element to click");
  await act(async () => {
    (el as HTMLElement).click();
    await tick();
  });
};
const type = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
    await tick();
  });
};
const segment = (host: Element, name: string, label: string) =>
  [...host.querySelectorAll(`[role="group"][aria-label="${name}"] button`)].find((b) => b.textContent === label) as HTMLButtonElement;

describe("Connections screens", () => {
  it("sends only sealed text and leaves no key in the form", async () => {
    const f = await setup("connections=key&service=posthog");
    const input = f.host.querySelector('input[type="password"]') as HTMLInputElement;
    await type(input, "not-a-real-key-123");
    await click(button(f.host, /^Connect$/));
    assert.equal(f.calls.create.length, 1);
    const body = f.calls.create[0]!.body;
    assert.equal(JSON.stringify(f.calls.create[0]).includes("not-a-real-key-123"), false);
    assert.equal(body.url, "https://mcp.posthog.com/mcp?mode=tools");
    const opened = await unseal(f.pair.privateKeyPkcs8, body.sealed!, {
      hostId: "alpha",
      cmdId: body.changeId!,
      slot: JSON.stringify([body.id, "https://mcp.posthog.com/mcp?mode=tools", "Authorization", null]),
    });
    assert.equal(opened.key, "not-a-real-key-123");
    assert.equal(input.value, "");
  });

  it("stops saving a key when the wolf's key fingerprint changed, until it is accepted", async () => {
    stored.set("wolfpack:connection-key:alpha", "1111111111111111");
    const f = await setup("connections=key&service=posthog");
    assert.match(text(f.host), /key has changed/);
    assert.equal(f.host.querySelector('input[type="password"]'), null);
    await click(button(f.host, /^Trust the new key$/));
    await act(async () => void (await tick(500)));
    await click(button(f.host, /^Confirm: trust the new key$/));
    assert.notEqual(f.host.querySelector('input[type="password"]'), null);
  });

  it("says the key is not protected", async () => {
    const f = await setup("connections=cn-1");
    assert.ok(text(f.host).includes("This wolf's shell can read this key. So can other wolves on this computer that run as the same user."), text(f.host));
    assert.match(text(f.host), /Not protected\./);
  });

  it("cannot allow a tool blocked for the pack", async () => {
    const f = await setup("connections=cn-1", [tool("drop_all", { status: "blocked" })]);
    assert.match(text(f.host), /Blocked for the pack/);
    assert.equal(segment(f.host, "drop_all", "Allow").disabled, true);
  });

  it("allows a changed tool only when the owner allows it again", async () => {
    const f = await setup("connections=cn-1", [tool("read_notes", { mode: "allow", status: "changed" })]);
    assert.match(text(f.host), /Changed, review/);
    assert.equal(segment(f.host, "read_notes", "Allow").getAttribute("aria-pressed"), "false");
    assert.equal(f.calls.rules.length, 0);
    await click(segment(f.host, "read_notes", "Allow"));
    assert.deepEqual(f.calls.rules[0]!.body, { rules: [{ tool: "read_notes", mode: "allow", hash: "sha256:read_notes0000000000" }] });
  });

  it("shows a service's tool names and descriptions as plain text", async () => {
    const f = await setup("connections=cn-1", [tool(HOSTILE, { description: HOSTILE })]);
    assert.ok(text(f.host).includes(HOSTILE));
    assert.equal(f.host.querySelector("img"), null);
    assert.equal(f.host.querySelector('a[href*="evil.example"]'), null);
  });
});
