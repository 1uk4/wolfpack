import { test } from "node:test";
import assert from "node:assert/strict";
import { GRAPH_COLOR_TOKENS, edgeStrokeWidth } from "../../../src/systems/graph/model/graph-style.ts";
import { domainColors, nodeStyle } from "../../../src/systems/graph/model/kb-graph-model.ts";

test("graph colours read the old console's tokens: edge from --ring, label from --muted-foreground, hover text from --foreground", () => {
	assert.deepEqual(GRAPH_COLOR_TOKENS, { node: "--primary", edge: "--ring", label: "--muted-foreground", hoverText: "--foreground" });
});

test("a saved edgeWidth of 0.2 strokes 0.2 screen px (no hairline floor), scaled by zoom", () => {
	assert.equal(edgeStrokeWidth(0.2, 1), 0.2);
	assert.equal(edgeStrokeWidth(0.2, 2), 0.1);
});

test("pinned domains keep their palette colour, an owner override wins, and other domains get a stable hue", () => {
	const c = domainColors({ domains: [{ name: "acme", color: "#112233" }], nodes: [{ domain: "wolfpack" }, { domain: "zzz" }] } as never);
	assert.equal(c.get("acme"), "#112233");
	assert.match(c.get("wolfpack")!, /^#[0-9a-f]{6}$/i);
	assert.notEqual(c.get("wolfpack"), c.get("zzz"));
	assert.equal(nodeStyle({ kind: "entry" }).radius, 1);
});
