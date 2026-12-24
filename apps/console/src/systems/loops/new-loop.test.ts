/** Seams: the draft mapping, createLoop through listLoops, and the wizard's step gating. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { draftLoop } from "./api/loops-draft.ts";
import { listLoops } from "./api/loops-api.ts";
import { createLoop, resetLoopStore, storedPrompt } from "./api/loops-store.ts";
import { DEFAULT_SETTINGS } from "./model/loop-editor.ts";
import { canAdvance, needsRedraft, type WizardFields } from "./model/new-loop.ts";

const NOW = Date.parse("2026-12-24T08:00:00Z");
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
  beforeEach(() => resetLoopStore());

  it("drafts weekdays 09:00 and a title from 'every morning'", async () => {
    const d = await draftLoop({ domain: "personal", wolf: "atlas", description: "every morning check the job boards. Be brief." }, 0);
    assert.equal(d.title, "Every morning check the job boards");
    assert.equal(d.settings.repeat, "0 9 * * 1-5");
    assert.equal(d.settings.whenBusy, "wait");
  });

  it("drafts a minute cadence from 'every 5 minutes'", async () => {
    const d = await draftLoop({ domain: "wolfpack", wolf: "nova", description: "Ping the build every 5 minutes" }, 0);
    assert.equal(d.settings.repeat, "*/5 * * * *");
  });

  it("createLoop adds an enabled loop under the domain's Loops initiative with its prompt", async () => {
    const id = await createLoop({ title: "Digest", domain: "personal", wolf: "bear", prompt: "Do it", settings: DEFAULT_SETTINGS }, NOW);
    const made = (await listLoops(NOW)).find((l) => l.id === id);
    assert.equal(made?.parentId, "loops-personal");
    assert.equal(made?.loop.enabled, true);
    assert.equal(made?.assignee, "bear");
    assert.equal(storedPrompt(id), "Do it");
  });

  it("gates Next on domain, wolf and description, then on a valid draft", () => {
    assert.equal(canAdvance("describe", fields({ wolf: "" })), false);
    assert.equal(canAdvance("describe", fields({ description: "  " })), false);
    assert.equal(canAdvance("describe", fields()), true);
    assert.equal(canAdvance("draft", fields({ settings: { ...DEFAULT_SETTINGS, repeat: "bad" } })), false);
    assert.equal(canAdvance("draft", fields()), true);
  });

  it("maps 60+ minute cadences to whole hours, rounded (90 minutes -> every 2 hours)", async () => {
    const cron = async (description: string) => (await draftLoop({ domain: "personal", wolf: "atlas", description }, 0)).settings.repeat;
    assert.equal(await cron("every 90 minutes"), "0 */2 * * *");
    assert.equal(await cron("every 60 minutes"), "0 * * * *");
    assert.equal(await cron("every 180 minutes"), "0 */3 * * *");
  });

  it("rejects the draft when the description says 'fail draft'", async () => {
    await assert.rejects(draftLoop({ domain: "personal", wolf: "atlas", description: "Please FAIL DRAFT" }, 0));
  });

  it("redrafts only when no draft exists or domain, wolf or description changed", () => {
    const src = { domain: "personal", wolf: "atlas", description: "x" };
    assert.equal(needsRedraft(src, null), true);
    assert.equal(needsRedraft(src, { ...src }), false);
    assert.equal(needsRedraft({ ...src, wolf: "nova" }, src), true);
    assert.equal(needsRedraft({ ...src, description: "y" }, src), true);
  });
});
