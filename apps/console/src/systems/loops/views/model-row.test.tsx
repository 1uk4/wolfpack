/** Seam: the loop detail panel's editor (Model row) over a fake SDK client. Catches: the loop write for a pick and for going back to the default, the default staying clickable when the wolf is out of reach, a failed model list. Misses: layout. */
import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import type { LoopItem } from "../model";

const { LoopPanel } = await import("./loop-panel.tsx");

afterEach(unmountView);

const rows = [
  { provider: "acme", id: "large-1", label: "Acme Large", kind: "chat", codingChat: true, reachable: true },
  { provider: "acme", id: "small-1", label: "Acme Small", kind: "chat", codingChat: true, reachable: true },
];
const settings = { tierModels: { main: "large-1" }, tierProviders: { main: "acme" } };

const loop = (model?: { provider: string; id: string }): LoopItem => ({
  id: "work-a",
  domain: "personal",
  title: "Digest",
  assignee: "atlas",
  prompt: "P",
  durationMinutes: 15,
  loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, ...(model ? { model } : {}) },
  runs7d: { ok: 0, failed: 0, skipped: 0 },
});

async function edit(item: LoopItem, o: { models?: () => unknown; settingsView?: () => unknown } = {}) {
  const writes: { loop?: Record<string, unknown> }[] = [];
  const api = {
    work: {
      get: async () => ({ item: { loop: item.loop }, etag: "e1" }),
      update: async (a: { body: never }) => {
        writes.push(a.body);
        return { item: {} };
      },
      listLoopRuns: async () => ({ items: [] }),
    },
    models: { list: async () => (o.models ? o.models() : { models: rows }) },
    wolves: { settingsView: async () => (o.settingsView ? o.settingsView() : settings) },
  };
  const m = await mountView(<LoopPanel loop={item} onClose={() => {}} onToggle={() => {}} tz="UTC" />, { hash: "#/loops", api });
  const read = text(m.host);
  await press(button(m.host, /^Edit$/));
  return { ...m, writes, read };
}
const press = async (el: HTMLElement | null | undefined) => {
  await act(async () => {
    el!.click();
    await tick();
  });
};
const trigger = () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!;
const option = (id: string) => document.body.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const saveButton = (host: Element) => button(host, /^Save$/)!;
const save = async (host: Element) => {
  const Ev = (globalThis.window as unknown as { Event: typeof Event }).Event;
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Ev("submit", { bubbles: true, cancelable: true }));
    await tick(30);
  });
};

describe("loop model row", () => {
  it("starts on the named default, and a pick enables Save and is written", async () => {
    const m = await edit(loop());
    assert.equal(trigger().textContent, "Default · Acme Large");
    assert.equal(saveButton(m.host).disabled, true);
    await press(trigger());
    await press(option("model-row-small-1"));
    assert.equal(trigger().textContent, "Acme Small");
    assert.equal(saveButton(m.host).disabled, false);
    await save(m.host);
    assert.deepEqual(
      m.writes.map((w) => w.loop?.model),
      [{ provider: "acme", id: "small-1" }],
    );
  });

  it("shows the pick by name in the panel, and going back to the default writes null", async () => {
    const m = await edit(loop({ provider: "acme", id: "small-1" }));
    assert.match(m.read, /Model: Acme Small/);
    await press(trigger());
    await press(option("model-row-large-1"));
    await save(m.host);
    assert.deepEqual(
      m.writes.map((w) => w.loop?.model),
      [null],
    );
  });

  it("keeps a plain default row when the settings cannot be read", async () => {
    const m = await edit(loop({ provider: "acme", id: "small-1" }), {
      settingsView: () => {
        throw new Error("offline");
      },
    });
    await press(trigger());
    await press(option("model-default"));
    assert.equal(trigger().textContent, "Wolf default");
    await save(m.host);
    assert.deepEqual(
      m.writes.map((w) => w.loop?.model),
      [null],
    );
  });

  it("keeps a plain default row when the default model is marked unreachable", async () => {
    await edit(loop({ provider: "acme", id: "small-1" }), {
      models: () => ({ models: rows.map((r) => ({ ...r, reachable: false, reason: "machine-unknown" })) }),
    });
    await press(trigger());
    assert.equal(option("model-default")?.disabled, false);
  });

  it("keeps the pick and the rest of the form when the model list fails to load", async () => {
    const m = await edit(loop({ provider: "acme", id: "small-1" }), {
      models: () => {
        throw new Error("boom");
      },
    });
    assert.match(text(m.host), /Could not load the model list/);
    assert.ok(button(m.host, /Retry/));
    assert.equal(trigger().textContent, "small-1");
    assert.equal(saveButton(m.host).disabled, true);
    await press(trigger());
    assert.equal(option("model-default")?.disabled, false);
  });
});
