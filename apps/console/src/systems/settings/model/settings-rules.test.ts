import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { parseHex, parseSize, parseWeight, darkPalette } = await import("./appearance.ts");
const { fuzzyRank } = await import("./fuzzy.ts");
const { checkKeySlot, checkKeyValue } = await import("./keys.ts");
const { checkMemoryModel, checkTierModel } = await import("./wolf-rules.ts");
const { eventBinding, effectiveBindings, formatBinding } = await import("./keymap.ts");

describe("appearance value rules", () => {
  it("accepts #rgb and #rrggbb, expands the short form, treats empty as unset and refuses the rest", () => {
    assert.deepEqual(parseHex("#abc"), { ok: true, value: "#aabbcc" });
    assert.deepEqual(parseHex(" #0F141A "), { ok: true, value: "#0f141a" });
    assert.deepEqual(parseHex(""), { ok: true, value: null });
    assert.deepEqual(parseHex("red"), { ok: false, error: "must be a #hex colour" });
    assert.deepEqual(parseHex("#abcd"), { ok: false, error: "must be a #hex colour" });
  });

  it("clamps size to 12-24 and weight to 100-900, rounds, unsets on empty and writes nothing for a non-number", () => {
    assert.deepEqual(parseSize("30"), { ok: true, value: 24 });
    assert.deepEqual(parseSize("5"), { ok: true, value: 12 });
    assert.deepEqual(parseSize("15.6"), { ok: true, value: 16 });
    assert.deepEqual(parseSize(""), { ok: true, value: null });
    assert.equal(parseSize("big").ok, false);
    assert.deepEqual(parseWeight("1000"), { ok: true, value: 900 });
    assert.deepEqual(parseWeight("50"), { ok: true, value: 100 });
    assert.equal(parseWeight("x").ok, false);
  });

  it("derives the dark palette by adding to each channel, capped at 255", () => {
    const p = darkPalette("#0f141a");
    assert.equal(p["--background"], "#0f141a");
    assert.equal(p["--primary-foreground"], "#0f141a");
    assert.equal(p["--card"], "#171c22");
    assert.equal(p["--accent"], "#252a30");
    assert.equal(p["--border"], "#3e4349");
    assert.equal(darkPalette("#f0f0f0")["--border"], "#ffffff");
  });
});

describe("stored appearance read (sanitizer)", () => {
  it("clamps out-of-range numbers, nulls invalid colours and keeps the font stack with the inter fallback", async () => {
    const { readAppearance, appearanceVars } = await import("./console-settings.ts");
    const a = readAppearance({
      appearance: { proseFontSize: 99, headingWeight: 5, boldColor: "red", italicColor: "#ABC", background: "#12", fontFamily: "Georgia" },
    });
    assert.equal(a.proseFontSize, 24);
    assert.equal(a.headingWeight, 100);
    assert.equal(a.boldColor, null);
    assert.equal(a.italicColor, "#aabbcc");
    assert.equal(a.background, null);
    assert.equal(appearanceVars(a, true)["--font-prose"], '"Georgia", var(--font-inter), ui-sans-serif, system-ui, sans-serif');
  });
});

describe("fuzzy ranking", () => {
  it("ranks the best match first, then alphabetical, and drops non-matches", () => {
    const items = ["Georgia", "Menlo", "Gill Sans", "Courier New"];
    assert.deepEqual(
      fuzzyRank("g", items, (s) => s),
      ["Georgia", "Gill Sans"],
    );
    assert.deepEqual(
      fuzzyRank("", items, (s) => s),
      ["Courier New", "Georgia", "Gill Sans", "Menlo"],
    );
    assert.deepEqual(
      fuzzyRank("geo", items, (s) => s),
      ["Georgia"],
    );
    assert.deepEqual(
      fuzzyRank("zzz", items, (s) => s),
      [],
    );
  });
});

describe("key slot and value rules", () => {
  it("allows 1-64 letters, digits, dot, underscore and dash in a slot", () => {
    assert.equal(checkKeySlot("anthropic"), null);
    assert.equal(checkKeySlot("a.b_c-1"), null);
    assert.notEqual(checkKeySlot(""), null);
    assert.notEqual(checkKeySlot("a b"), null);
    assert.notEqual(checkKeySlot("x".repeat(65)), null);
  });

  it("refuses an empty value, spaces, non-ASCII and the shell characters", () => {
    assert.equal(checkKeyValue("  "), "enter a key, or use Remove");
    assert.equal(checkKeyValue("sk-abc123"), null);
    for (const bad of ["a b", 'a"b', "a'b", "a\\b", "a$b", "a#b", "caf\u00e9"]) assert.notEqual(checkKeyValue(bad), null, bad);
  });
});

const catalog = {
  models: [
    { provider: "anthropic", id: "claude-sonnet-5-5", label: "S" },
    { provider: "openai", id: "gpt-9", label: "G" },
  ],
};

describe("wolf model rules", () => {
  it("lets memory use only an Anthropic model from the catalog; a clear is fine", () => {
    assert.equal(checkMemoryModel("claude-sonnet-5-5", catalog), null);
    assert.equal(checkMemoryModel(null, catalog), null);
    assert.equal(checkMemoryModel("gpt-9", catalog), "Memory can only use an Anthropic model from the catalog");
  });

  it("requires a tier's model to belong to its provider; legacy subscription ids check against the anthropic catalog", () => {
    assert.equal(checkTierModel("anthropic", "claude-sonnet-5-5", catalog), null);
    assert.equal(checkTierModel("claude-stateless", "claude-sonnet-5-5", catalog), null); // LEGACY ids check against the anthropic catalog
    assert.equal(checkTierModel("claude-bridge", "claude-sonnet-5-5", catalog), null);
    assert.notEqual(checkTierModel("claude-bridge", "gpt-9", catalog), null);
    assert.equal(checkTierModel("openai", "gpt-9", catalog), null);
    assert.notEqual(checkTierModel("openai", "claude-sonnet-5-5", catalog), null);
    assert.notEqual(checkTierModel("mystery", "x", catalog), null);
    assert.equal(checkTierModel("openai", null, catalog), null);
  });
});

describe("keymap", () => {
  it("ignores a modifier-only press and normalises the next key with its modifiers", () => {
    assert.equal(eventBinding({ key: "Shift", ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }), null);
    assert.equal(eventBinding({ key: "k", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }), "Mod+k");
    assert.equal(eventBinding({ key: "K", ctrlKey: true, metaKey: false, altKey: true, shiftKey: true }), "Mod+Alt+Shift+k");
  });

  it("lays overrides over the defaults and formats keycaps per platform", () => {
    assert.deepEqual(effectiveBindings({ a: "Mod+k", b: "Mod+j" }, { b: "Mod+l" }), { a: "Mod+k", b: "Mod+l" });
    assert.equal(formatBinding("Mod+Shift+k", true), "\u2318\u21e7K");
    assert.equal(formatBinding("Mod+Shift+k", false), "Ctrl+Shift+K");
  });
});
