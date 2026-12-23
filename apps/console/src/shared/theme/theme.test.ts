/** Seam: src/shared/theme: the token stylesheet and applyThemePreference. Misses how the browser paints them. */
import "../../testing/dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { applyThemePreference } from "./theme.ts";

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
const NAMES = [
  "background",
  "foreground",
  "card",
  "popover",
  "secondary",
  "muted",
  "primary",
  "primary-foreground",
  "accent",
  "muted-foreground",
  "border",
  "input",
  "ring",
  "destructive",
  "thread-accent",
  "thread-accent-foreground",
];

describe("theme tokens", () => {
  it("defines every token in the light default, the system-dark media block and the data-theme=dark block", () => {
    const root = css.slice(0, css.indexOf("@media"));
    const media = css.slice(css.indexOf("@media"), css.indexOf('html[data-theme="dark"]'));
    const dark = css.slice(css.indexOf('html[data-theme="dark"]'));
    for (const n of NAMES)
      for (const [where, block] of [
        ["root", root],
        ["media", media],
        ["dark", dark],
      ] as const)
        assert.match(block, new RegExp(`--${n}:`), `${n} in ${where}`);
    assert.match(css, /html\[data-theme="light"\]/);
    assert.match(media, /#0f141a/i);
    assert.match(media, /#2dd4bf/i);
  });
});

describe("applyThemePreference", () => {
  it("sets data-theme for light and dark and removes it for system", () => {
    const html = document.documentElement;
    applyThemePreference("dark");
    assert.equal(html.getAttribute("data-theme"), "dark");
    applyThemePreference("light");
    assert.equal(html.getAttribute("data-theme"), "light");
    applyThemePreference("system");
    assert.equal(html.hasAttribute("data-theme"), false);
  });
});
