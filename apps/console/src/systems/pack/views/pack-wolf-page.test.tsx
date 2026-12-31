import { button, createConnectionStore, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WolfPage } = await import("./wolves.tsx");
afterEach(unmountView);

/** Types into a React-controlled field: the native setter, then an input event. */
function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
  el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
}

function fakeApi() {
  const calls = { put: [] as unknown[][], reset: [] as unknown[][], retire: [] as unknown[][], update: [] as unknown[][], restart: [] as unknown[] };
  const prompts = [
    { id: "wolf.greeting", group: "Wolf", label: "Greeting", editable: true, text: "Hello", source: "default", etag: "p1" },
    { id: "memory.observe", group: "Memory", label: "Observe", editable: true, text: "Watch", source: "override", etag: "m1" },
  ];
  const api = {
    wolves: {
      get: async () => ({ revision: 4, etag: "e.4", wolf: { machine: "acme", status: "active", persona: { color: "#aabbcc" } } }),
      listPrompts: async () => ({ prompts }),
      putPrompts: async (...a: unknown[]) => {
        calls.put.push(a);
        return { ...prompts[0], text: "Hi", source: "override", etag: "p2" };
      },
      resetPrompt: async (...a: unknown[]) => {
        calls.reset.push(a);
        return prompts[1];
      },
      retire: async (...a: unknown[]) => {
        calls.retire.push(a);
        return { reassigned: [], released: [] };
      },
      update: async (...a: unknown[]) => {
        calls.update.push(a);
        return { revision: 5, etag: "e.5", wolf: {} };
      },
      restart: async (a: unknown) => {
        calls.restart.push(a);
        return {};
      },
    },
  };
  return { api, calls };
}

describe("Pack wolf page", () => {
  it("saves a tier's provider together with its model through the wolf settings route", async () => {
    const f = fakeApi();
    const puts: unknown[][] = [];
    const models = [
      { provider: "anthropic", id: "opus", label: "Opus", kind: "chat", codingChat: true },
      { provider: "openai", id: "gpt-9", label: "GPT 9", kind: "chat", codingChat: true },
    ];
    const api = {
      ...f.api,
      models: { list: async () => ({ source: "builtin", models }) },
      wolves: {
        ...f.api.wolves,
        settingsView: async () => ({
          etag: "s1",
          config: {},
          editable: ["models.fast.provider", "models.fast.model"],
          tierModels: { main: "opus", smart: "opus", fast: "opus" },
          env: [],
          restartNeeded: false,
          restartable: true,
          restartAvailableInSeconds: 0,
        }),
        updateSettings: async (...a: unknown[]) => {
          puts.push(a);
          return {};
        },
      },
    };
    const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api });
    await act(async () => {
      (m.host.querySelector('[aria-label="fast model"]') as HTMLElement).click();
      await tick();
    });
    await act(async () => {
      (document.body.querySelector('[data-testid="model-tab-openai"]') as HTMLElement).click();
      await tick();
    });
    await act(async () => {
      (document.body.querySelector('[data-testid="model-row-gpt-9"]') as HTMLElement).click();
      await tick();
    });
    assert.deepEqual(puts, [
      [{ path: { name: "alpha" }, body: { set: { "models.fast.provider": "openai", "models.fast.model": "gpt-9" } } }, { ifMatch: "s1" }],
    ]);
  });

  it("saves the memory model to the pack with the entry's etag, offering Anthropic models only", async () => {
    const f = fakeApi();
    const models = [
      { provider: "anthropic", id: "opus", label: "Opus", kind: "chat", codingChat: true },
      { provider: "openai", id: "gpt-9", label: "GPT 9", kind: "chat", codingChat: true },
    ];
    const api = { ...f.api, models: { list: async () => ({ source: "builtin", models }) } };
    const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api });
    await act(async () => {
      (m.host.querySelector('[aria-label="Memory model"]') as HTMLElement).click();
      await tick();
    });
    assert.ok(document.body.querySelector('[data-testid="model-row-gpt-9"]') === null);
    await act(async () => {
      (document.body.querySelector('[data-testid="model-row-opus"]') as HTMLElement).click();
      await tick();
    });
    assert.deepEqual(f.calls.update, [[{ path: { name: "alpha" }, body: { runtime: { memory: { model: "opus" } } } }, { ifMatch: "e.4" }]]);
    assert.match(text(m.host), /Memory model saved\./);
  });

  it("disables the memory model picker while the hub is offline", async () => {
    const connection = createConnectionStore();
    connection.report("fail");
    const api = { ...fakeApi().api, models: { list: async () => ({ source: "builtin", models: [] }) } };
    const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api, connection });
    assert.equal((m.host.querySelector('[aria-label="Memory model"]') as HTMLButtonElement).disabled, true);
  });

  it("says the model list failed to load in place of the memory model picker, and retries", async () => {
    let fail = true;
    const list = async () => {
      if (fail) throw new Error("GET /v1/models failed");
      return { source: "builtin", models: [{ provider: "anthropic", id: "opus", label: "Opus", kind: "chat", codingChat: true }] };
    };
    const api = { ...fakeApi().api, models: { list } };
    const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api });
    assert.match(text(m.host), /Couldn.t load the model list/);
    assert.ok(m.host.querySelector('[aria-label="Memory model"]') === null);
    fail = false;
    await act(async () => {
      button(m.host, /^retry$/i)!.click();
      await tick();
    });
    assert.ok(m.host.querySelector('[aria-label="Memory model"]') !== null);
    assert.doesNotMatch(text(m.host), /Couldn.t load the model list/);
  });

  it("shows the saved model with a restart note and button only while it differs from the running one", async () => {
    const f = fakeApi();
    const models = [
      { provider: "anthropic", id: "opus", label: "Opus", kind: "chat", codingChat: true },
      { provider: "anthropic", id: "haiku", label: "Haiku", kind: "chat", codingChat: true },
    ];
    const api = {
      ...f.api,
      models: { list: async () => ({ source: "builtin", models }) },
      wolves: {
        ...f.api.wolves,
        settingsView: async () => ({
          etag: "s1",
          config: { models: { fast: { provider: "anthropic", model: "haiku" } } },
          editable: ["models.fast.model"],
          tierModels: { main: "opus", smart: "opus", fast: "opus" },
          env: [],
          restartNeeded: true,
          restartable: true,
          restartAvailableInSeconds: 0,
        }),
      },
    };
    const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api });
    assert.match((m.host.querySelector('[aria-label="fast model"]') as HTMLElement).textContent ?? "", /Haiku/);
    assert.equal((text(m.host).match(/Saved\. Restart alpha to use it \(running: Opus\)\./g) ?? []).length, 1);
    await act(async () => {
      button(m.host, /^restart$/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.restart, [{ path: { name: "alpha" } }]);
  });

  it("saves a prompt with the etag it loaded, and filters prompts by scope", async () => {
    const f = fakeApi();
    const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api: f.api });
    assert.match(text(m.host), /Greeting/);
    await act(async () => {
      button(m.host, /^memory$/i)!.click();
      await tick();
    });
    assert.doesNotMatch(text(m.host), /Greeting/);
    assert.match(text(m.host), /Observe/);
    await act(async () => {
      button(m.host, /^wolf$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /greeting/i)!.click();
      await tick();
    });
    await act(async () => {
      button(document.body, /^edit$/i)!.click();
      await tick();
    });
    const ta = document.body.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      typeInto(ta, "Hi");
      await tick();
    });
    await act(async () => {
      button(document.body, /^save$/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.put[0], [{ path: { name: "alpha", id: "wolf.greeting" }, body: { text: "Hi" } }, { ifMatch: "p1" }]);
  });

  it("retires with the wolf to reassign work to, and shows plain text when the wolf-host settings fail to load", async () => {
    const f = fakeApi();
    const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api: f.api });
    assert.match(text(m.host), /Couldn.t load this wolf.s model settings/);
    assert.doesNotMatch(text(m.host), /\/v1\//);
    const reassign = m.host.querySelector("input[aria-label='Reassign work to']") as HTMLInputElement;
    await act(async () => {
      typeInto(reassign, "beta");
      await tick();
    });
    await act(async () => {
      button(m.host, /^retire$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm retire$/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.retire[0], [{ path: { name: "alpha" }, body: { reassignTo: "beta" } }, { ifMatch: "e.4" }]);
  });
});
