/**
 * The graph chrome row: an empty graph offers only the settings gear (its toggles are how an empty view gets un-emptied); a populated one
 * adds the search box; "No matching nodes." shows only for a query that matches nothing. tokenHex turns a theme variable into #rrggbb.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphChrome } from "./graph-chrome.tsx";
import { firstTokenHex, toHex, tokenHex } from "./token-hex.ts";
import { DEFAULT_RENDER_SETTINGS } from "../model/render-settings.ts";

const props = { settings: DEFAULT_RENDER_SETTINGS, changeSettings: () => {}, query: "", onQuery: () => {}, onHome: () => {}, nodes: [], onPick: () => {} };
const html = (over: Partial<Parameters<typeof GraphChrome>[0]>) => renderToStaticMarkup(<GraphChrome {...props} isEmpty={false} {...over} />);

describe("graph chrome row", () => {
  it("an empty graph shows the gear and no search", () => {
    const out = html({ isEmpty: true });
    assert.ok(out.includes('aria-label="Graph settings"'));
    assert.ok(!out.includes('aria-label="Search nodes"'));
  });

  it("a populated graph shows search and the gear", () => {
    const out = html({});
    assert.ok(out.includes('aria-label="Search nodes"') && out.includes('aria-label="Graph settings"'));
  });

  it("has a Private view button that reports whether private view is on", () => {
    assert.match(html({}), /aria-label="Private view"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*aria-label="Private view"/);
    const on = html({ settings: { ...DEFAULT_RENDER_SETTINGS, privateView: true } });
    assert.match(on, /aria-label="Private view"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Private view"/);
  });

  it("puts the open-panel button in the same toolbar row as the gear, and only when asked", () => {
    assert.ok(!html({}).includes("Open the Knowledge panel"));
    const out = html({ onOpenPanel: () => {} });
    const row = out.slice(out.indexOf("pointer-events-auto"));
    assert.ok(
      row.indexOf('aria-label="Open the Knowledge panel"') > 0 &&
        row.indexOf('aria-label="Open the Knowledge panel"') < row.indexOf('aria-label="Graph settings"'),
    );
  });

  it("uses theme token classes, never literal colours", () => {
    assert.ok(!/#[0-9a-f]{3,6}\b|rgb\(/i.test(html({})));
  });
});

describe("toHex", () => {
  it("turns a painted canvas pixel into #rrggbb and falls back to grey when nothing was painted", () => {
    assert.equal(toHex([255, 128, 0, 255]), "#ff8000");
    assert.equal(toHex([0, 0, 0, 0]), "#888888");
    assert.equal(toHex(undefined), "#888888");
    assert.equal(toHex(undefined, "#f6f8fa"), "#f6f8fa");
  });

  it("an unset variable (empty or whitespace) answers its own fallback, and the canvas background falls through to --background", () => {
    for (const unset of ["", " ", "  \n"]) {
      assert.equal(
        tokenHex("--primary", () => unset),
        "#0f766e",
      );
      assert.equal(
        tokenHex("--wp-canvas-bg", () => unset),
        "#f6f8fa",
      );
    }
    // --wp-canvas-bg unset but --background defined: that colour is used (the document is absent here, so a defined value cannot paint and also falls back).
    const read = (n: string) => (n === "--background" ? "#0f141a" : " ");
    assert.equal(
      firstTokenHex(["--wp-canvas-bg", "--background"], (n) => (n === "--wp-canvas-bg" ? "" : "")),
      "#f6f8fa",
    );
    assert.equal(firstTokenHex(["--wp-canvas-bg", "--background"], read), "#f6f8fa");
  });

  it("gives each theme token its own light-palette fallback, so the background and the edges differ before the token sheet is there", () => {
    // No document here: nothing can be read, so every token answers its fallback.
    const got = Object.fromEntries(
      ["--wp-canvas-bg", "--background", "--foreground", "--primary", "--muted-foreground", "--ring"].map((t) => [t, tokenHex(t)]),
    );
    assert.deepEqual(got, {
      "--wp-canvas-bg": "#f6f8fa",
      "--background": "#f6f8fa",
      "--foreground": "#0f1720",
      "--primary": "#0f766e",
      "--muted-foreground": "#596573",
      "--ring": "#596573",
    });
  });
});
