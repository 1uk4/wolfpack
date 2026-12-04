/** Region blur (one box-blur round on a float alpha plane) and the cluster label wrap. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { blurRadiusOf, boxBlurRound } from "../../../src/systems/graph/views/canvas/region-blur.ts";
import { wrapRegionLabel } from "../../../src/systems/graph/views/canvas/region-label-wrap.ts";

describe("boxBlurRound", () => {
	const dot = () => {
		const a = new Float32Array(25);
		a[2 * 5 + 2] = 255;
		return a;
	};
	const sum = (a: Float32Array) => a.reduce((s, v) => s + v, 0);

	test("spreads a pixel without losing or gaining alpha", () => {
		const out = boxBlurRound(dot(), 5, 5, 1);
		assert.ok(Math.abs(sum(out) - 255) < 1e-3);
		assert.ok(out[12]! < 255 && out[12]! > 0, "centre drops but stays lit");
		assert.ok(out[2 * 5 + 3]! > 0, "a neighbour gains");
		assert.equal(out[0], 0, "the corner is out of reach");
	});

	test("radius 0 copies the plane", () => {
		const src = dot();
		const out = boxBlurRound(src, 5, 5, 0);
		assert.deepEqual([...out], [...src]);
		assert.notEqual(out, src);
	});
});

describe("blurRadiusOf", () => {
	test("is the blur in cells, at least 1, and 0 when blur is 0", () => {
		assert.equal(blurRadiusOf(40, 4), 10);
		assert.equal(blurRadiusOf(1, 4), 1);
		assert.equal(blurRadiusOf(0, 4), 0);
	});
});

describe("wrapRegionLabel (5 px per character)", () => {
	const five = (s: string) => s.length * 5;

	test("breaks between words and keeps every line within the width", () => {
		assert.deepEqual(wrapRegionLabel("aaa bbb ccc ddd", five, 20, 4), ["aaa", "bbb", "ccc", "ddd"]);
		assert.deepEqual(wrapRegionLabel("aa bb cc dd", five, 25, 3), ["aa bb", "cc dd"]);
	});

	test("overflow folds into the last line, ellipsised to fit", () => {
		const lines = wrapRegionLabel("aaaa bbbb cccc dddd eeee", five, 20, 2);
		assert.equal(lines.length, 2);
		assert.ok(lines[1]!.endsWith("…"));
		assert.ok(lines.every((l) => five(l) <= 20));
	});

	test("a word wider than the line is split by characters", () => {
		const lines = wrapRegionLabel("/very/long/path/with/no/spaces/at/all", five, 20, 3);
		assert.equal(lines.length, 3);
		assert.ok(lines[2]!.endsWith("…"));
		assert.ok(lines.every((l) => five(l) <= 20));
	});

	test("text that fits has no ellipsis", () => {
		assert.deepEqual(wrapRegionLabel("short", five, 220, 3), ["short"]);
	});
});
