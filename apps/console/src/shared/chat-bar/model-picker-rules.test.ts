import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ModelRow } from "@wolfpack/protocol";
import { tierPick, tierLabel, pickerProviders, badgeVisible, compactLabel, defaultDetail } from "./model-picker-rules.ts";

const row = (o: Partial<ModelRow> & { id: string }): ModelRow => ({ provider: "anthropic", label: o.id, kind: "chat", codingChat: true, ...o });
const rows: ModelRow[] = [
  row({ id: "opus", label: "Opus 5.5", hint: "Deepest reasoning" }),
  row({ id: "sonnet", label: "Sonnet 5.5", default: true }),
  { provider: "deepgram", id: "nova", label: "Nova", kind: "speech", codingChat: false },
  row({ provider: "openai", id: "gpt", label: "GPT", reachable: false, reason: "not-supported" }),
];

describe("model picker rules", () => {
  it("hides the badge on closed and sub-agent threads, compacts the phone label, names the default's model", () => {
    assert.deepEqual(
      [
        badgeVisible({ kind: "feature", closed: true }),
        badgeVisible({ kind: "home" }),
        badgeVisible({ kind: "feature", parentThreadId: "p" }),
        badgeVisible({ kind: "process" }),
      ],
      [false, true, false, false],
    );
    assert.equal(compactLabel("Claude Sonnet 5.5", "anthropic"), "Sonnet 5.5");
    assert.equal(defaultDetail({ model: null, effective: { provider: "anthropic", id: "opus" } }, rows), "Opus 5.5");
    assert.equal(defaultDetail({ model: { provider: "anthropic", id: "opus" } }, rows), null);
  });
});

describe("pickerProviders options", () => {
  it("lists every chat row with includeAll but never a speech row, limits providers, and keeps a current pick the catalog lacks", () => {
    const ids = (o: Parameters<typeof pickerProviders>[1]) => pickerProviders(rows, o).flatMap((p) => p.models.map((m) => `${p.provider}/${m.id}`));
    assert.deepEqual(ids({ includeAll: true, providers: ["anthropic", "deepgram"] }), ["anthropic/opus", "anthropic/sonnet"]);
    assert.deepEqual(ids({ includeAll: true }), ["anthropic/opus", "anthropic/sonnet", "openai/gpt"]);
    assert.deepEqual(ids({ current: { provider: "anthropic", id: "legacy" } }), ["anthropic/opus", "anthropic/sonnet", "anthropic/legacy", "openai/gpt"]);
  });

  it("groups rows by provider and shows a plug-in provider as its own group with its label, hint and price", () => {
    const plug = row({
      provider: "acme",
      id: "a-1",
      label: "Acme One",
      providerLabel: "Acme Cloud",
      hint: "Quick",
      price: { input: 1, output: 2 },
      source: "plugin",
    });
    const groups = pickerProviders([...rows, plug]);
    const acme = groups.find((g) => g.provider === "acme")!;
    assert.equal(acme.label, "Acme Cloud");
    assert.deepEqual(
      acme.models.map((m) => [m.id, m.hint, m.price]),
      [["a-1", "Quick", "$1 / $2"]],
    );
    assert.equal(
      groups.find((g) => g.provider === "anthropic")!.models.some((m) => m.id === "a-1"),
      false,
    );
  });
});

describe("tierPick", () => {
  const dup = [
    { provider: "anthropic", id: "sonnet-x" },
    { provider: "plugin", id: "sonnet-x" },
  ];
  it("uses the tier's provider over the first catalog match, and falls back to the id lookup when unknown", () => {
    assert.deepEqual(tierPick(dup, "sonnet-x", "plugin"), { provider: "plugin", id: "sonnet-x" });
    assert.deepEqual(tierPick(dup, "sonnet-x", "anthropic"), { provider: "anthropic", id: "sonnet-x" });
    assert.deepEqual(tierPick(dup, "sonnet-x"), { provider: "anthropic", id: "sonnet-x" });
  });
});

describe("tierLabel", () => {
  it("takes the label from the tier's own provider row when the id is listed under two providers", () => {
    const dup = [
      { provider: "anthropic", id: "sonnet-x", label: "Sonnet X" },
      { provider: "plugin", id: "sonnet-x", label: "Sonnet X 1M" },
    ];
    assert.equal(tierLabel(dup, "sonnet-x", "plugin"), "Sonnet X 1M");
    assert.equal(tierLabel(dup, "sonnet-x", "anthropic"), "Sonnet X");
    assert.equal(tierLabel(dup, "sonnet-x"), "Sonnet X");
  });
});

describe("tier provider absent from the catalog", () => {
  const rows = [
    { provider: "anthropic", id: "sonnet-x", label: "Sonnet X" },
    { provider: "plugin", id: "sonnet-x", label: "Sonnet X 1M" },
  ];
  it("falls back to the id lookup and the pick and label agree", () => {
    assert.deepEqual(tierPick(rows, "sonnet-x", "ghost"), { provider: "anthropic", id: "sonnet-x" });
    assert.equal(tierLabel(rows, "sonnet-x", "ghost"), "Sonnet X");
  });
});
