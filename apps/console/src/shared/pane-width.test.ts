/** Seam: src/shared/panes/width.ts (open width resolution). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SystemManifest } from "./manifest.ts";
import { NARROW, WIDE, openShare, parseWidth, ratioForOpen } from "./panes/width.ts";

const sys = (id: string, path: string, pane: typeof WIDE): SystemManifest =>
  ({
    id,
    label: id,
    required: false,
    routes: [{ id, path, title: id, pane }],
    links: {},
    nav: [],
    palette: [],
    topics: [],
    consumes: [],
  }) as unknown as SystemManifest;
const systems = [sys("side", "/side", NARROW), sys("work", "/work", WIDE)];

describe("open width", () => {
  it("prefers the Settings override over the manifest width, and the manifest over 50%", () => {
    assert.equal(openShare("/side", NARROW, { "/side": { ratio: 0.4 } }, 1000), 0.4);
    assert.equal(openShare("/side", NARROW, {}, 1000), 0.32);
    assert.equal(openShare("/x", undefined, {}, 1000), 0.5);
  });
  it("turns px into a share of the area, within min/max and the 15-85% bounds", () => {
    assert.equal(openShare("/m", { width: { px: 100 }, min: 200 }, {}, 1000), 0.2);
    assert.equal(openShare("/m", { width: { px: 900 }, max: 600 }, {}, 1000), 0.6);
    assert.equal(openShare("/m", { width: { px: 50 } }, {}, 1000), 0.15);
  });
  it("opening Memory beside a view gives it the narrow share, and two wide views split 50/50", () => {
    assert.equal(ratioForOpen("/side", systems, {}, 1600), 0.8);
    assert.equal(ratioForOpen("/work", systems, {}, 1600), 0.5);
  });
  it("parses px and percent, empty as reset, and refuses nonsense", () => {
    assert.deepEqual(parseWidth("420"), { ok: true, value: { px: 420 } });
    assert.deepEqual(parseWidth("40%"), { ok: true, value: { ratio: 0.4 } });
    assert.deepEqual(parseWidth(""), { ok: true, value: null });
    assert.equal(parseWidth("99%").ok, false);
  });
});
