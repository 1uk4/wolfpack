import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redact, redactCard, redactLines } from "./privacy.ts";
import { DEFAULT_RENDER_SETTINGS, sanitizeRenderSettings } from "./render-settings.ts";
import { formatFeed } from "../../../shared/activity-feed/feed.ts";
import { LiveOverlay } from "../views/canvas/live-overlay.ts";

describe("private view redaction", () => {
  it("redact returns nothing for a title when private (no dots), and keeps empty text empty", () => {
    assert.equal(redact("Trip to Lisbon", true), "");
    assert.equal(redact("Trip to Lisbon", false), "Trip to Lisbon");
    assert.equal(redact("", true), "");
    assert.equal(redact(undefined, true), undefined);
  });
  it("redactLines drops every line when private: no dots, no characters", () => {
    assert.deepEqual(redactLines(["Acme Cards", "app"], true), []);
    assert.deepEqual(redactLines(["Acme Cards"], false), ["Acme Cards"]);
  });
  it("redactCard empties the title and drops summary, domain, section and links, but keeps kind, stage and wolf", () => {
    const card = {
      id: "work:x",
      kind: "work" as const,
      title: "Fix Mom's invoice",
      summary: "secret",
      domain: { name: "personal", label: "Personal" },
      section: { id: "s", label: "Taxes" },
      stage: "doing",
      wolf: "alpha",
      parent: { id: "p", label: "Parent title" },
      dependencies: [{ id: "d", label: "Dep title" }],
      openHref: "/work/x",
    };
    const r = redactCard(card as never, true) as typeof card;
    assert.equal(r.title, "");
    assert.equal(r.summary, undefined);
    assert.equal(r.domain, undefined);
    assert.equal(r.section, undefined);
    assert.equal(r.parent, null);
    assert.deepEqual(r.dependencies, []);
    assert.equal(r.openHref, undefined);
    assert.deepEqual([r.kind, r.stage, r.wolf], ["work", "doing", "alpha"]);
    assert.equal(redactCard(card as never, false), card);
  });
  it("the feed keeps the wolf and verb but drops the target title in private", () => {
    const e = { id: "1", at: 1, verb: "kb-read", actor: { wolf: "alpha" }, target: { kind: "kb-entry", id: "kb-x", title: "Tax notes" } };
    assert.equal(formatFeed([e] as never, { private: true })[0]!.text.includes("Tax notes"), false);
    assert.equal(formatFeed([e] as never, { private: false })[0]!.text.includes("Tax notes"), true);
  });
  it("overlay cards show a wolf's name but drop thread titles and the lines that would carry them", () => {
    const o = new LiveOverlay(() => {});
    o.setPrivate(true);
    const item = {
      kind: "thread",
      key: "alpha/t1",
      wolf: "alpha",
      threadId: "t1",
      label: "Plan my divorce",
      x: 0,
      y: 0,
      r: 1,
      alpha: 1,
      needsYou: false,
      online: true,
      color: "#fff",
    };
    const card = o.cardFor({ item, sx: 0, sy: 0 } as never);
    assert.equal(card.title, "");
    assert.ok(card.lines.includes("Wolf: alpha"));
    const f = o.cardFor({ item: { ...item, kind: "feature", nodeLabel: "Secret item" }, sx: 0, sy: 0 } as never);
    assert.equal(
      f.lines.some((l: string) => /Secret|Work item|•/.test(l)),
      false,
    );
    const wolf = o.cardFor({ item: { ...item, kind: "wolf", label: "alpha" }, sx: 0, sy: 0 } as never);
    assert.equal(wolf.title, "alpha");
  });
});

describe("privateView setting", () => {
  it("defaults to false for old files and keeps only a real true", () => {
    assert.equal(DEFAULT_RENDER_SETTINGS.privateView, false);
    assert.equal(sanitizeRenderSettings({}).privateView, false);
    assert.equal(sanitizeRenderSettings({ privateView: "yes" }).privateView, false);
    assert.equal(sanitizeRenderSettings({ privateView: true }).privateView, true);
  });
});
