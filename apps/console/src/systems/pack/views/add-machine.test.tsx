import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { MachinesSection } = await import("./sections.tsx");
afterEach(() => unmountView());
const state = { status: "connected" };
const connected = { get: () => state, subscribe: () => () => {} } as never;

function fakeApi(mintFails = false) {
  const calls: string[] = [];
  const api = {
    machines: {
      list: async () => {
        calls.push("list");
        return { revision: 1, etag: "e1", machines: [] };
      },
      create: async (a: { body: { name: string } }, o: { ifMatch: string }) => {
        calls.push(`create ${a.body.name} ${o.ifMatch}`);
        return {};
      },
    },
    identity: {
      mintPairingCode: async (a: { body: { label: string; scope: string } }) => {
        calls.push(`mint ${a.body.label} ${a.body.scope}`);
        if (mintFails) throw Object.assign(new Error("mint down"), { code: "unavailable" });
        return { code: "ABCD-1234", expiresAt: "2026-12-24T00:00:00Z" };
      },
    },
    wolves: { list: async () => ({ items: [], next: null }) },
    presence: { get: async () => ({ machines: [], wolves: [], consoles: [], hub: {} }) },
    pack: { health: async () => ({ status: "ok", at: 1, hub: { status: "ok" }, machines: [], wolves: [] }) },
  };
  return { api, calls };
}

async function add(host: HTMLElement, name: string) {
  const input = host.querySelector<HTMLInputElement>("input[aria-label='Machine name']")!;
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, name);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await act(async () => {
    button(host, /add machine/i)!.click();
    await tick(40);
  });
}

describe("Add machine", () => {
  it("creates with If-Match, then mints a machine-scoped code and shows the install line with Copy and the Tailscale note", async () => {
    const f = fakeApi();
    const m = await mountView(<MachinesSection />, { hash: "#/pack", api: f.api });
    await add(m.host, "box1");
    assert.deepEqual(f.calls.filter((c) => c !== "list"), ["create box1 e1", "mint box1 machine:box1"]);
    assert.match(text(m.host), /curl -fsSL 'https:\/\/hub\.example\/v1\/install' \| sh -s -- --hub 'https:\/\/hub\.example' --code 'ABCD-1234'/);
    assert.match(text(m.host), /Tailscale/);
    assert.ok(button(m.host, /copy command/i));
    await act(async () => {
      button(m.host, /^done$/i)!.click();
      await tick();
    });
    assert.doesNotMatch(text(m.host), /ABCD-1234/);
  });

  it("a failed mint shows the error and no install line", async () => {
    const f = fakeApi(true);
    const m = await mountView(<MachinesSection />, { hash: "#/pack", api: f.api });
    await add(m.host, "box1");
    assert.ok(f.calls.includes("create box1 e1"));
    assert.doesNotMatch(text(m.host), /curl -fsSL/);
    assert.match(text(m.host), /mint down|unavailable|could not|failed/i);
  });
});
