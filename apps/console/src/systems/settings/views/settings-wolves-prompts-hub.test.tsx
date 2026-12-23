import { createConnectionStore, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client";

const { WolvesSection } = await import("./wolves.tsx");
const { PromptsSection } = await import("./prompts.tsx");
const { HubSection } = await import("./hub.tsx");

afterEach(unmountView);

const Ev = () => (globalThis.window as unknown as { Event: typeof Event }).Event;
const click = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new (Ev())("click", { bubbles: true }));
    await tick();
  });
// Types like a user: React only sees a change through the native setter plus an input event.
const type = (el: HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new (Ev())("input", { bubbles: true }));
    await tick();
  });
const btn = (host: Element, re: RegExp) =>
  [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "") || re.test(b.getAttribute("aria-label") ?? "")) as HTMLButtonElement;

const catalog = {
  source: "builtin",
  models: [
    { provider: "anthropic", id: "claude-opus-5-5", label: "Claude Opus 5.5", contextWindow: 1_000_000 },
    { provider: "anthropic", id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", contextWindow: 200_000, default: true },
  ],
};

describe("settings wolves", () => {
  it("saves a tier's provider with its model, and offers only Anthropic models for memory", async () => {
    const calls: unknown[][] = [];
    const models = [...catalog.models, { provider: "openai", id: "gpt-9", label: "GPT 9", contextWindow: 100_000 }].map((m) => ({
      kind: "chat",
      codingChat: true,
      ...m,
    }));
    const api = {
      models: { list: async () => ({ source: "builtin", models }) },
      wolves: {
        list: async () => ({ items: [{ id: "alpha", name: "alpha" }], next: null }),
        get: async () => ({
          revision: 3,
          etag: '"e3"',
          wolf: {
            machine: "acme",
            tiers: { main: { provider: "anthropic", model: "claude-sonnet-5-5" } },
            runtime: { memory: { model: "claude-sonnet-5-5" } },
          },
        }),
        update: async (...a: unknown[]) => {
          calls.push(a);
          return { revision: 4, etag: '"e4"', wolf: {} };
        },
      },
    };
    await mountView(<WolvesSection />, { hash: "#/settings", api });
    await click(btn(document.body, /Memory model/));
    assert.equal(document.body.querySelector('[data-testid="model-row-gpt-9"]'), null);
    await click(btn(document.body, /Memory model/));
    await click(btn(document.body, /Smart model/));
    await click(document.body.querySelector('[data-testid="model-tab-openai"]')!);
    await click(document.body.querySelector('[data-testid="model-row-gpt-9"]')!);
    assert.deepEqual(calls, [[{ path: { name: "alpha" }, body: { tiers: { smart: { provider: "openai", model: "gpt-9" } } } }, { ifMatch: '"e3"' }]]);
  });
  it("saves a memory model with the pack's etag, and turns the pickers off while offline", async () => {
    const calls: unknown[][] = [];
    const api = {
      models: { list: async () => catalog },
      wolves: {
        list: async () => ({ items: [{ id: "alpha", name: "alpha" }], next: null }),
        get: async () => ({
          revision: 3,
          etag: '"e3"',
          wolf: {
            machine: "acme",
            tiers: { main: { provider: "anthropic", model: "claude-sonnet-5-5" } },
            runtime: { memory: { model: "claude-sonnet-5-5" } },
          },
        }),
        update: async (...a: unknown[]) => {
          calls.push(a);
          return { revision: 4, etag: '"e4"', wolf: {} };
        },
      },
    };
    const m = await mountView(<WolvesSection />, { hash: "#/settings", api });
    assert.match(btn(m.host, /Memory model/).textContent!, /Claude Sonnet 5\.5/);
    await click(btn(m.host, /Memory model/));
    await click(document.body.querySelector('[data-testid="model-row-claude-opus-5-5"]')!);
    assert.deepEqual(calls, [[{ path: { name: "alpha" }, body: { runtime: { memory: { model: "claude-opus-5-5" } } } }, { ifMatch: '"e3"' }]]);
    unmountView();
    const connection = createConnectionStore();
    connection.report("fail");
    const off = await mountView(<WolvesSection />, { hash: "#/settings", api, connection });
    assert.equal(btn(off.host, /Memory model/).disabled, true);
    assert.match(text(off.host), /Offline: settings can only be changed/);
  });

  it("says the section is read-only when the hub refuses a non-owner", async () => {
    const api = {
      models: { list: async () => catalog },
      wolves: {
        list: async () => {
          throw new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
        },
      },
    };
    const m = await mountView(<WolvesSection />, { hash: "#/settings", api });
    assert.match(text(m.host), /Only the owner can change wolf settings/);
  });
});

describe("settings prompts", () => {
  const prompts = [
    { id: "persona", group: "Wolf", label: "Persona", editable: true, text: "Be brief.", source: "default", etag: "h1" },
    { id: "compact", group: "System", label: "Compaction", editable: false, text: "Summarise.", source: "default", etag: "h2" },
  ];
  function fake(put: (...a: unknown[]) => Promise<unknown>) {
    return { wolves: { list: async () => ({ items: [{ id: "alpha", name: "alpha" }], next: null }), listPrompts: async () => ({ prompts }), putPrompts: put } };
  }

  it("saves an edited prompt with its etag as If-Match, and only editable prompts get an editor", async () => {
    const calls: unknown[][] = [];
    const m = await mountView(<PromptsSection />, {
      hash: "#/settings",
      api: fake(async (...a) => {
        calls.push(a);
        return { ...prompts[0], text: "Be very brief.", source: "override", etag: "h3" };
      }),
    });
    await click(btn(m.host, /Persona/));
    assert.equal(m.host.querySelectorAll("textarea").length, 0, "prompt opens read-only");
    await click(btn(m.host, /^Edit$/));
    assert.equal(m.host.querySelectorAll("textarea").length, 1, "Edit shows the editor");
    const area = m.host.querySelector("textarea") as HTMLTextAreaElement;
    await type(area, "Be very brief.");
    await click(btn(m.host, /Save Persona/));
    assert.deepEqual(calls, [[{ path: { name: "alpha", id: "persona" }, body: { text: "Be very brief." } }, { ifMatch: "h1" }]]);
  });

  it("opens the graph named in ?graph= and writes the picked graph back to the address", async () => {
    const m = await mountView(<PromptsSection />, { hash: "#/settings?graph=tools", api: fake(async () => ({})) });
    const tab = (name: string) => [...m.host.querySelectorAll('[role="tab"]')].find((t) => t.textContent === name) as HTMLElement;
    assert.equal(tab("Tools").getAttribute("aria-selected"), "true");
    await click(tab("Compaction") as HTMLButtonElement);
    assert.match(window.location.hash, /graph=compaction/);
  });

  it("shows a plain save error when the prompt changed under the editor", async () => {
    const m = await mountView(<PromptsSection />, {
      hash: "#/settings",
      api: fake(async () => {
        throw new V1ClientError("conflict", "etag", undefined, undefined, 409);
      }),
    });
    await click(btn(m.host, /Persona/));
    await click(btn(m.host, /^Edit$/));
    await type(m.host.querySelector("textarea") as HTMLTextAreaElement, "x");
    await click(btn(m.host, /Save Persona/));
    assert.match(text(m.host), /Couldn.t save. Reopen the prompt/);
  });
});

describe("settings hub", () => {
  it("shows version, minimum client and which secrets are set, never a value", async () => {
    const api = {
      settings: {
        get: async () => ({
          version: "0.2.0",
          minClientVersion: "0.1.0",
          prompts: [],
          config: { anthropic: { apiKey: { set: true } }, openai: { apiKey: { set: false } }, port: 3311 },
        }),
      },
    };
    const m = await mountView(<HubSection />, { hash: "#/settings", api });
    assert.match(text(m.host), /0\.2\.0/);
    assert.match(text(m.host), /Minimum client\s*0\.1\.0/);
    assert.match(text(m.host), /anthropic\.apiKey\s*set/);
    assert.match(text(m.host), /openai\.apiKey\s*not set/);
    assert.match(text(m.host), /Read-only here/);
  });

  it("says only the owner can see hub settings when the hub refuses", async () => {
    const api = {
      settings: {
        get: async () => {
          throw new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
        },
      },
    };
    const m = await mountView(<HubSection />, { hash: "#/settings", api });
    assert.match(text(m.host), /Only the owner can see hub settings/);
  });
});
