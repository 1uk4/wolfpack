/** show_view frame objects feed the bar's frame badges (TH-20.5, TH-20.6): upsert by objectId, rev order, 50 cap, dismissals, path safety. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
Object.assign(globalThis, { window: { localStorage }, localStorage });
const fb = await import("./frame-badges.ts");

describe("frame records", () => {
  beforeEach(() => mem.clear());

  it("a frame becomes a badge titled by its first two words; a newer rev replaces it and an older one does not", () => {
    fb.recordFrame("w/t", { objectId: "o1", path: "a/b.html", title: "Sales funnel by week", rev: 2 });
    assert.deepEqual(
      fb.readFrameBadges("w/t").map((b) => [b.objectId, b.path, b.label, b.fullTitle]),
      [["o1", "a/b.html", "Sales funnel", "Sales funnel by week"]],
    );
    fb.recordFrame("w/t", { objectId: "o1", path: "a/b.html", title: "Old", rev: 1 });
    assert.equal(fb.readFrameBadges("w/t")[0]!.fullTitle, "Sales funnel by week");
    fb.recordFrame("w/t", { objectId: "o1", path: "a/b.html", title: "New title", rev: 3 });
    assert.equal(fb.readFrameBadges("w/t").length, 1);
    assert.equal(fb.readFrameBadges("w/t")[0]!.fullTitle, "New title");
  });

  it("keeps the newest 50, drops the dismissal of a frame that left the cap, and refuses unsafe paths", () => {
    for (let i = 0; i < 51; i++) fb.recordFrame("w/t", { objectId: `o${i}`, path: `f${i}.html` });
    mem.set("wolfpack:frame-dismissed:w/t:o1", "1");
    fb.recordFrame("w/t", { objectId: "o51", path: "f51.html" });
    assert.equal(fb.readFrameBadges("w/t").length, 50);
    assert.equal(fb.readFrameBadges("w/t")[0]!.objectId, "o2");
    assert.equal(mem.has("wolfpack:frame-dismissed:w/t:o1"), false);
    fb.recordFrame("w/t", { objectId: "bad", path: "../x.html" });
    fb.recordFrame("w/t", { objectId: "bad2", path: "x.txt" });
    assert.equal(
      fb.readFrameBadges("w/t").some((b) => b.objectId.startsWith("bad")),
      false,
    );
  });
});
