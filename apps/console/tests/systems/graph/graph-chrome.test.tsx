/**
 * The graph chrome row: an empty graph offers only the settings gear (its toggles are how an empty view gets un-emptied); a populated one
 * adds the search box; "No matching nodes." shows only for a query that matches nothing. tokenHex turns a theme variable into #rrggbb.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphChrome } from "../../../src/systems/graph/views/GraphChrome.tsx";
import { toHex } from "../../../src/systems/graph/views/token-hex.ts";
import { DEFAULT_RENDER_SETTINGS } from "../../../src/systems/graph/model/render-settings.ts";

const props = { settings: DEFAULT_RENDER_SETTINGS, changeSettings: () => {}, query: "", onQuery: () => {}, onHome: () => {}, noMatch: false };
const html = (over: Partial<Parameters<typeof GraphChrome>[0]>) => renderToStaticMarkup(<GraphChrome {...props} isEmpty={false} {...over} />);

describe("graph chrome row", () => {
	it("an empty graph shows the gear and no search", () => {
		const out = html({ isEmpty: true });
		assert.ok(out.includes('aria-label="Graph settings"'));
		assert.ok(!out.includes('type="search"'));
	});

	it("a populated graph shows search and the gear, and the no-match line only when nothing matches", () => {
		const out = html({});
		assert.ok(out.includes('type="search"') && out.includes('aria-label="Graph settings"'));
		assert.ok(!out.includes("No matching nodes."));
		assert.ok(html({ query: "zzz", noMatch: true }).includes("No matching nodes."));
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
	});
});
