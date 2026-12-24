/** Seams: the draft mapping and the wizard's step gating. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { previewDraftLoop } from "./api/loops-draft.ts";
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
  it("drafts weekdays 09:00 and a title from 'every morning'", async () => {
    const d = await previewDraftLoop({ domain: "personal", wolf: "atlas", description: "every morning check the job boards. Be brief." }, 0);
    assert.equal(d.title, "Every morning check the job boards");
    assert.equal(d.settings.repeat, "0 9 * * 1-5");
    assert.equal(d.settings.whenBusy, "wait");
  });

  it("drafts a minute cadence from 'every 5 minutes'", async () => {
    const d = await previewDraftLoop({ domain: "wolfpack", wolf: "nova", description: "Ping the build every 5 minutes" }, 0);
    assert.equal(d.settings.repeat, "*/5 * * * *");
  });

  it("gates Next on domain, wolf and description, then on a valid draft", () => {
    assert.equal(canAdvance("describe", fields({ wolf: "" })), false);
    assert.equal(canAdvance("describe", fields({ description: "  " })), false);
    assert.equal(canAdvance("describe", fields()), true);
    assert.equal(canAdvance("draft", fields({ settings: { ...DEFAULT_SETTINGS, repeat: "bad" } })), false);
    assert.equal(canAdvance("draft", fields()), true);
  });

  it("maps 60+ minute cadences to whole hours, rounded (90 minutes -> every 2 hours)", async () => {
    const cron = async (description: string) => (await previewDraftLoop({ domain: "personal", wolf: "atlas", description }, 0)).settings.repeat;
    assert.equal(await cron("every 90 minutes"), "0 */2 * * *");
    assert.equal(await cron("every 60 minutes"), "0 * * * *");
    assert.equal(await cron("every 180 minutes"), "0 */3 * * *");
  });

  it("the preview stub rejects a description that says 'fail draft' (its way to reach the error state)", async () => {
    await assert.rejects(previewDraftLoop({ domain: "personal", wolf: "atlas", description: "Please FAIL DRAFT" }, 0));
  });

  it("redrafts only when no draft exists or domain, wolf or description changed", () => {
    const src = { domain: "personal", wolf: "atlas", description: "x" };
    assert.equal(needsRedraft(src, null), true);
    assert.equal(needsRedraft(src, { ...src }), false);
    assert.equal(needsRedraft({ ...src, wolf: "nova" }, src), true);
    assert.equal(needsRedraft({ ...src, description: "y" }, src), true);
  });
});
