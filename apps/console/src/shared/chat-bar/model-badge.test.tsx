/** Seam: ModelBadge (src/shared/chat-bar/model-badge) over a fake SDK client in a DOM. Catches: the badge naming the effective model and warning on fallback, hidden non-coding rows, disabled unreachable rows, the PUT bodies of a pick and of the default entry, a refused PUT shown in the picker. Misses: layout (popover vs sheet look) and the real hub. */
import { mountView, unmountView, tick, text } from "../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { ModelBadge } = await import("./model-badge.tsx");

const models = [
  {
    provider: "anthropic",
    id: "opus",
    label: "Opus 5.5",
    kind: "chat",
    codingChat: true,
    reachable: true,
    hint: "Deepest reasoning",
    price: { input: 5, output: 25 },
  },
  { provider: "anthropic", id: "sonnet", label: "Sonnet 5.5", kind: "chat", codingChat: true, reachable: true, default: true },
  { provider: "anthropic", id: "haiku", label: "Haiku 5.5", kind: "chat", codingChat: true, reachable: false, reason: "no-key" },
  { provider: "deepgram", id: "nova", label: "Nova 3", kind: "speech", codingChat: false },
];

function setup(thread: unknown, putError?: string) {
  const puts: unknown[] = [];
  let current = thread;
  const api = {
    models: { list: async () => ({ models, source: "builtin" }) },
    threads: {
      getModel: async () => current,
      setModel: async ({ body }: { body: unknown }) => {
        puts.push(body);
        if (!putError) current = { model: (body as { model: unknown }).model, effective: { provider: "anthropic", id: "haiku" } };
        if (putError) throw new Error(putError);
        return body;
      },
    },
  };
  return { api, puts };
}
const q = (host: Element, id: string) => host.ownerDocument.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const open = async (host: Element) => {
  await act(async () => {
    q(host, "model-badge")!.click();
    await tick();
  });
};

afterEach(() => unmountView());

describe("model badge and picker", () => {
  it("names the effective model and warns when the pick fell back", async () => {
    const s = setup({ model: { provider: "openai", id: "gpt" }, effective: { provider: "anthropic", id: "opus" }, fallback: true });
    const { host } = await mountView(<ModelBadge wolf="ada" threadId="ada/a" phone={false} />, { hash: "#/", api: s.api });
    assert.match(text(q(host, "model-badge")!), /Opus 5\.5/);
    assert.equal(q(host, "model-badge")!.getAttribute("data-warn"), "true");
  });
  it("lists coding rows only, disables unreachable ones, and shows hint and price", async () => {
    const s = setup({ model: null, effective: { provider: "anthropic", id: "sonnet" } });
    const { host } = await mountView(<ModelBadge wolf="ada" threadId="ada/a" phone={false} />, { hash: "#/", api: s.api });
    await open(host);
    assert.equal(q(host, "model-row-nova"), null);
    assert.equal((q(host, "model-row-haiku") as HTMLButtonElement).disabled, true);
    assert.match(text(q(host, "model-row-opus")!), /Deepest reasoning[\s\S]*\$5 \/ \$25/);
    assert.match(text(q(host, "model-picker")!), /Sticks to this thread\. Workers keep their own models\./);
  });
  it("a pick sends provider and id; the default entry sends null", async () => {
    const s = setup({ model: null, effective: { provider: "anthropic", id: "sonnet" } });
    const { host } = await mountView(<ModelBadge wolf="ada" threadId="ada/a" phone={false} />, { hash: "#/", api: s.api });
    await open(host);
    await act(async () => {
      q(host, "model-row-opus")!.click();
      await tick();
    });
    await open(host);
    await act(async () => {
      q(host, "model-default")!.click();
      await tick();
    });
    assert.deepEqual(s.puts, [{ model: { provider: "anthropic", id: "opus" } }, { model: null }]);
  });
  it("shows a refused pick inside the picker", async () => {
    const s = setup({ model: null }, "not a coding model");
    const { host } = await mountView(<ModelBadge wolf="ada" threadId="ada/a" phone />, { hash: "#/", api: s.api });
    await open(host);
    await act(async () => {
      q(host, "model-row-opus")!.click();
      await tick();
    });
    assert.match(text(q(host, "model-error")!), /not a coding model/);
    assert.equal(q(host, "model-picker")!.getAttribute("data-layout"), "sheet");
  });
  it("a successful pick refreshes the badge name", async () => {
    const s = setup({ model: null, effective: { provider: "anthropic", id: "sonnet" } });
    const { host } = await mountView(<ModelBadge wolf="ada" threadId="ada/a" phone={false} />, { hash: "#/", api: s.api });
    await open(host);
    await act(async () => {
      q(host, "model-row-opus")!.click();
      await tick();
    });
    assert.match(text(q(host, "model-badge")!), /Haiku 5\.5/);
  });
  it("the phone sheet closes on Escape, on the backdrop and after a pick", async () => {
    const s = setup({ model: null, effective: { provider: "anthropic", id: "sonnet" } });
    const { host } = await mountView(<ModelBadge wolf="ada" threadId="ada/a" phone />, { hash: "#/", api: s.api });
    await open(host);
    assert.equal(q(host, "model-picker")!.closest("[role=dialog]")!.getAttribute("aria-modal"), "true");
    await act(async () => {
      document.dispatchEvent(Object.assign(new Event("keydown", { bubbles: true }), { key: "Escape" }));
      await tick();
    });
    assert.equal(q(host, "model-picker"), null);
    await open(host);
    await act(async () => {
      const scrim = document.querySelector("[data-sheet-scrim]") as HTMLElement;
      for (const t of ["pointerdown", "pointerup", "click"]) scrim.dispatchEvent(new Event(t, { bubbles: true }));
      await tick();
    });
    assert.equal(q(host, "model-picker"), null);
    await open(host);
    await act(async () => {
      q(host, "model-row-opus")!.click();
      await tick();
    });
    assert.equal(q(host, "model-picker"), null);
  });
  it("hides the provider tabs when the catalog has one provider, and a reopened picker drops the old error", async () => {
    const s = setup({ model: null }, "not a coding model");
    const { host } = await mountView(<ModelBadge wolf="ada" threadId="ada/a" phone={false} />, { hash: "#/", api: s.api });
    await open(host);
    assert.equal(q(host, "model-tab-anthropic"), null);
    await act(async () => {
      q(host, "model-row-opus")!.click();
      await tick();
    });
    assert.ok(q(host, "model-error"));
    await act(async () => {
      q(host, "model-badge")!.click();
      await tick();
    });
    await open(host);
    assert.equal(q(host, "model-error"), null);
  });
});
