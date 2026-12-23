import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { sanitizeRenderSettings } from "./render-settings.ts";

/** A hand-written saved file: a settings value from an older build still loads, and the loader leaves its input alone. */
describe("saved render settings fixture", () => {
  it("keeps the stored bitmap and depth mode, drops the stale arrowLength, and does not mutate the input", () => {
    const raw = JSON.parse(readFileSync(new URL("../__fixtures__/saved-render-settings.json", import.meta.url), "utf8"));
    const before = JSON.stringify(raw);
    const out = sanitizeRenderSettings(raw) as unknown as Record<string, unknown> & { regions: { bitmap: number }; physics: { depthMode: string } };
    assert.equal(out.regions.bitmap, 384);
    assert.equal(out.physics.depthMode, "vertical");
    assert.ok(!("arrowLength" in out));
    assert.equal(JSON.stringify(raw), before);
  });
});
