/** Seams: the wizard's step gating. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_SETTINGS } from "./model/loop-editor.ts";
import { canAdvance, needsRedraft, type WizardFields } from "./model/new-loop.ts";

const fields = (o: Partial<WizardFields> = {}): WizardFields => ({
  domain: "personal",
  wolf: "atlas",
  description: "x",
  title: "t",
  prompt: "p",
  settings: DEFAULT_SETTINGS,
  ...o,
});

describe("new loop wizard", () => {
  it("gates Next on domain, wolf and description, then on a valid draft", () => {
    assert.equal(canAdvance("describe", fields({ wolf: "" })), false);
    assert.equal(canAdvance("describe", fields({ description: "  " })), false);
    assert.equal(canAdvance("describe", fields()), true);
    assert.equal(canAdvance("draft", fields({ settings: { ...DEFAULT_SETTINGS, repeat: "bad" } })), false);
    assert.equal(canAdvance("draft", fields()), true);
  });

  it("redrafts only when no draft exists or domain, wolf or description changed", () => {
    const src = { domain: "personal", wolf: "atlas", description: "x" };
    assert.equal(needsRedraft(src, null), true);
    assert.equal(needsRedraft(src, { ...src }), false);
    assert.equal(needsRedraft({ ...src, wolf: "nova" }, src), true);
    assert.equal(needsRedraft({ ...src, description: "y" }, src), true);
  });
});
