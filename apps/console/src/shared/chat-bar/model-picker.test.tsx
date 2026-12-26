/** Seam: ModelPicker (src/shared/chat-bar/model-picker) and useModelCatalog over a fake SDK client. Catches: a non-Anthropic catalog provider listed with no UI change, the default row and footer being opt-in props, the hook asking the hub with and without a wolf. Misses: layout, and the settings pages around it. */
import { mountView, unmountView, tick, text } from "../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { ModelPicker } = await import("./model-picker.tsx");
const { useModelCatalog } = await import("../query/frame-hooks.ts");

const models = [
  { provider: "anthropic", id: "opus", label: "Opus 5.5", kind: "chat", codingChat: true, reachable: true },
  { provider: "openai", id: "gpt-9", label: "GPT 9", kind: "chat", codingChat: true, reachable: true, hint: "Fast", price: { input: 2, output: 8 } },
];
const q = (host: Element, id: string) => host.ownerDocument.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

function Harness({ withExtras, picks }: { withExtras: boolean; picks: unknown[] }) {
  return (
    <ModelPicker
      models={models as never}
      value={{ provider: "openai", id: "gpt-9" }}
      onChange={(m) => {
        picks.push(m);
      }}
      phone={false}
      {...(withExtras ? { defaultRow: { label: "Wolf default" }, footer: "Sticks to this thread." } : {})}
      trigger={({ toggle }) => (
        <button type="button" data-testid="open" onClick={toggle}>
          open
        </button>
      )}
    />
  );
}
const open = async (host: Element) => {
  await act(async () => {
    q(host, "open")!.click();
    await tick();
  });
};

afterEach(() => unmountView());

describe("shared model picker", () => {
  it("lists an OpenAI model with price and a check, and a pick reports provider and id", async () => {
    const picks: unknown[] = [];
    const { host } = await mountView(<Harness withExtras={false} picks={picks} />, { hash: "#/", api: {} });
    await open(host);
    const row = q(host, "model-row-gpt-9")!;
    assert.match(text(row), /GPT 9[\s\S]*Fast[\s\S]*\$2 \/ \$8 per 1M tokens/);
    assert.equal(row.getAttribute("aria-current"), "true");
    await act(async () => {
      q(host, "model-tab-anthropic")!.click();
      await tick();
    });
    await act(async () => {
      q(host, "model-row-opus")!.click();
      await tick();
    });
    assert.deepEqual(picks, [{ provider: "anthropic", id: "opus" }]);
  });
  it("shows the default row and footer only when given", async () => {
    const bare = await mountView(<Harness withExtras={false} picks={[]} />, { hash: "#/", api: {} });
    await open(bare.host);
    assert.equal(q(bare.host, "model-default"), null);
    assert.doesNotMatch(text(q(bare.host, "model-picker")!), /Sticks to this thread/);
    unmountView();
    const full = await mountView(<Harness withExtras picks={[]} />, { hash: "#/", api: {} });
    await open(full.host);
    assert.match(text(q(full.host, "model-default")!), /Wolf default/);
    assert.match(text(q(full.host, "model-picker")!), /Sticks to this thread\./);
  });
});

describe("useModelCatalog", () => {
  it("is one hook: the plain catalog without a wolf, the wolf's reachability with one", async () => {
    const asked: unknown[] = [];
    const api = {
      models: {
        list: async (a?: { query?: { wolf?: string } }) => {
          asked.push(a?.query?.wolf ?? null);
          return { models, source: "builtin" };
        },
      },
    };
    function Probe({ wolf }: { wolf?: string }) {
      const r = useModelCatalog(wolf).data;
      return <p data-testid="n">{r ? r.length : "…"}</p>;
    }
    const a = await mountView(<Probe />, { hash: "#/", api });
    await act(async () => {
      await tick();
    });
    assert.equal(text(q(a.host, "n")!), "2");
    unmountView();
    const b = await mountView(<Probe wolf="ada" />, { hash: "#/", api });
    await act(async () => {
      await tick();
    });
    assert.equal(text(q(b.host, "n")!), "2");
    assert.deepEqual(asked, [null, "ada"]);
  });

  it("anchors the popover on the settings trigger: the trigger receives the anchor ref and reports open", async () => {
    const { ModelSelectTrigger } = await import("./model-picker.tsx");
    const seen: { el: HTMLElement | null } = { el: null };
    const { host } = await mountView(
      <ModelPicker
        models={models as never}
        value={{ provider: "openai", id: "gpt-9" }}
        onChange={() => {}}
        phone={false}
        includeAll
        trigger={({ open, toggle }) => (
          <ModelSelectTrigger
            ref={(el) => {
              seen.el = el;
            }}
            label="main model"
            name="GPT 9"
            open={open}
            toggle={toggle}
          />
        )}
      />,
      { hash: "#/", api: {} },
    );
    const btn = host.ownerDocument.querySelector('[aria-label="main model"]') as HTMLElement;
    assert.equal(seen.el, btn);
    assert.equal(btn.getAttribute("aria-expanded"), "false");
    await act(async () => {
      btn.click();
      await tick();
    });
    assert.equal(btn.getAttribute("aria-expanded"), "true");
    assert.ok(host.ownerDocument.querySelector('[data-testid="model-picker"]'));
  });
});
