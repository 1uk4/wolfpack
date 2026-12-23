/** Seam: the shared safe-area utilities in static-shell globals.css. Protects the one mechanism every phone surface uses. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "static-shell", "app", "globals.css"), "utf8");
const utility = (name: string) => new RegExp(`@utility ${name} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";

describe("safe-area utilities", () => {
  it("maps each side utility to the device inset", () => {
    assert.match(css, /--safe-top:\s*env\(safe-area-inset-top\)/);
    assert.match(utility("pt-safe"), /padding-top:\s*var\(--safe-top\)/);
    assert.match(utility("pb-safe"), /padding-bottom:\s*var\(--safe-bottom\)/);
    assert.match(utility("px-safe"), /padding-left:\s*var\(--safe-left\)[\s\S]*padding-right:\s*var\(--safe-right\)/);
  });
});
