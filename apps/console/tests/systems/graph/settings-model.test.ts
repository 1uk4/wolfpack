/** The graph render settings: ladders, tuning, slider maths and the sanitiser (the shared contract with the hub prefs). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	BITMAP_OPTIONS,
	CHARGE_RANGE,
	CLUSTER_LABEL_SIZE_LADDER,
	CLUSTER_PULL_RANGE,
	DEFAULT_PHYSICS_TUNING,
	DEFAULT_RENDER_SETTINGS,
	DEFAULT_REGION_TUNING,
	DEPTH_BASE_RADIUS_RANGE,
	DEPTH_SPACING_RANGE,
	DEPTH_STRENGTH_RANGE,
	EDGE_WIDTH_LADDER,
	GRAVITY_RANGE,
	LABEL_SIZE_LADDER,
	LABEL_ZOOM_LADDER,
	LINK_DISTANCE_RANGE,
	LINK_STRENGTH_RANGE,
	NODE_SIZE_LADDER,
	REGION_BLUR_LADDER,
	REGION_DILATION_LADDER,
	REGION_EDGE_ALPHA_LADDER,
	VELOCITY_DECAY_RANGE,
	fromLadderPosition,
	fromOffSliderPosition,
	fromSliderPosition,
	labelZoomDisplay,
	sanitizePhysicsTuning,
	sanitizeRegionTuning,
	sanitizeRenderSettings,
	snapToLadder,
	toLadderPosition,
	toOffSliderPosition,
	toSliderPosition,
} from "../../../src/systems/graph/model/render-settings.ts";

const world = (o: object) => sanitizeRenderSettings({ sizeUnits: "world", ...o });
const ladders = [NODE_SIZE_LADDER, EDGE_WIDTH_LADDER, LABEL_SIZE_LADDER, CLUSTER_LABEL_SIZE_LADDER, LABEL_ZOOM_LADDER, REGION_DILATION_LADDER, REGION_BLUR_LADDER, REGION_EDGE_ALPHA_LADDER];

describe("ladders", () => {
	test("every ladder has 11 clean stops, and each default sits on stop 5", () => {
		for (const l of ladders) {
			assert.equal(l.length, 11);
			assert.ok(l.every((v) => Number.isInteger(v * 40)), `unclean stop in ${l.join(",")}`);
		}
		assert.equal(NODE_SIZE_LADDER[5], DEFAULT_RENDER_SETTINGS.nodeSize);
		assert.equal(EDGE_WIDTH_LADDER[5], DEFAULT_RENDER_SETTINGS.edgeWidth);
		assert.equal(LABEL_ZOOM_LADDER[5], DEFAULT_RENDER_SETTINGS.labelZoom);
		assert.equal(LABEL_SIZE_LADDER[5], DEFAULT_RENDER_SETTINGS.labelSize);
		assert.equal(CLUSTER_LABEL_SIZE_LADDER[5], DEFAULT_RENDER_SETTINGS.clusterLabelSize);
		assert.equal(REGION_DILATION_LADDER[5], DEFAULT_REGION_TUNING.dilation);
		assert.equal(REGION_BLUR_LADDER[4], 30);
		assert.deepEqual([...BITMAP_OPTIONS], [128, 192, 256, 384, 512]);
	});

	test("snapToLadder picks the nearest stop, ties low, clamping at the ends", () => {
		assert.equal(snapToLadder(2.18, NODE_SIZE_LADDER), 2);
		assert.equal(snapToLadder(3.9, NODE_SIZE_LADDER), 4);
		assert.equal(snapToLadder(0.63, NODE_SIZE_LADDER), 0.75);
		assert.equal(snapToLadder(1.25, NODE_SIZE_LADDER), 1);
		assert.equal(snapToLadder(999, NODE_SIZE_LADDER), 12);
		assert.equal(snapToLadder(-1, NODE_SIZE_LADDER), 0.25);
	});

	test("slider position is index x 10 and back, clamped to the ends", () => {
		assert.equal(toLadderPosition(NODE_SIZE_LADDER[3]!, NODE_SIZE_LADDER), 30);
		assert.equal(fromLadderPosition(-20, NODE_SIZE_LADDER), NODE_SIZE_LADDER[0]);
		assert.equal(fromLadderPosition(120, NODE_SIZE_LADDER), NODE_SIZE_LADDER[10]);
		assert.equal(fromLadderPosition(54, NODE_SIZE_LADDER), NODE_SIZE_LADDER[5]);
		assert.equal(fromLadderPosition(58, NODE_SIZE_LADDER), NODE_SIZE_LADDER[6]);
	});

	test("the label zoom reads as a multiple of the default", () => {
		assert.equal(labelZoomDisplay(0.5), "1×");
		assert.equal(labelZoomDisplay(0.75), "1.5×");
		assert.equal(labelZoomDisplay(0.0625), "0.13×");
	});
});

describe("log sliders", () => {
	test("a value maps to its place on the log scale and back", () => {
		assert.equal(toSliderPosition(240, 120, 480), 50);
		assert.ok(Math.abs(fromSliderPosition(50, 120, 480) - 240) < 1e-9);
		assert.ok(Math.abs(fromSliderPosition(toSliderPosition(7, 1, 100), 1, 100) - 7) < 1e-9);
	});

	test("every physics default sits within 0.6 of the slider middle", () => {
		const d = DEFAULT_PHYSICS_TUNING;
		const at = [
			toSliderPosition(-d.chargeStrength, -CHARGE_RANGE.max, -CHARGE_RANGE.min),
			toSliderPosition(d.linkStrength, LINK_STRENGTH_RANGE.min, LINK_STRENGTH_RANGE.max),
			toSliderPosition(d.linkDistance, LINK_DISTANCE_RANGE.min, LINK_DISTANCE_RANGE.max),
			toSliderPosition(d.gravity, GRAVITY_RANGE.min, GRAVITY_RANGE.max),
			toSliderPosition(d.clusterPull, CLUSTER_PULL_RANGE.min, CLUSTER_PULL_RANGE.max),
			toSliderPosition(d.velocityDecay, VELOCITY_DECAY_RANGE.min, VELOCITY_DECAY_RANGE.max),
			toSliderPosition(d.depthStrength, DEPTH_STRENGTH_RANGE.min, DEPTH_STRENGTH_RANGE.max),
			toSliderPosition(d.depthSpacing, DEPTH_SPACING_RANGE.min, DEPTH_SPACING_RANGE.max),
			toSliderPosition(d.depthBaseRadius, DEPTH_BASE_RADIUS_RANGE.min, DEPTH_BASE_RADIUS_RANGE.max),
		];
		for (const p of at) assert.ok(Math.abs(p - 50) < 0.6, `position ${p}`);
	});

	test("the off variants keep 0 as off at position 0", () => {
		const { min, max } = CLUSTER_PULL_RANGE;
		assert.equal(toOffSliderPosition(0, min, max), 0);
		assert.equal(fromOffSliderPosition(0, min, max), 0);
		assert.ok(Math.abs(fromOffSliderPosition(toOffSliderPosition(0.15, min, max), min, max) - 0.15) < 1e-9);
	});
});

describe("sanitizeRenderSettings", () => {
	test("anything that is not an object gives the defaults", () => {
		for (const junk of [null, undefined, "junk", 42]) assert.deepEqual(sanitizeRenderSettings(junk), DEFAULT_RENDER_SETTINGS);
	});

	test("defaults are the documented ones", () => {
		const d = DEFAULT_RENDER_SETTINGS;
		assert.deepEqual([d.sizeUnits, d.nodeSize, d.edgeWidth, d.labelZoom, d.labelSize, d.clusterLabels, d.clusterLabelSize], ["world", 2, 1, 0.5, 3, true, 14]);
		assert.deepEqual(d.regions, { dilation: 20, blur: 40, bitmap: 256, edgeAlpha: 0.2, enabled: true });
	});

	test("ladder fields snap to a stop and a non-number gives the default", () => {
		assert.equal(world({ nodeSize: 999 }).nodeSize, 12);
		assert.equal(world({ edgeWidth: 0 }).edgeWidth, 0.1);
		assert.equal(world({ labelZoom: 100 }).labelZoom, 3);
		assert.equal(world({ labelSize: "big" }).labelSize, 3);
		assert.equal(world({ clusterLabelSize: "huge" }).clusterLabelSize, 14);
		assert.equal(world({ clusterLabels: "yes" }).clusterLabels, true);
		assert.deepEqual([21, 999, 1].map((v) => world({ clusterLabelSize: v }).clusterLabelSize), [20, 28, 7]);
		const s = sanitizeRenderSettings({ sizeUnits: "world", nodeSize: 0.3, edgeWidth: 0.1, labelSize: 0.3 });
		assert.deepEqual({ nodeSize: s.nodeSize, edgeWidth: s.edgeWidth, labelSize: s.labelSize }, { nodeSize: 0.25, edgeWidth: 0.1, labelSize: 0.5 });
	});

	test("a legacy file resets only the size fields whose meaning changed", () => {
		const s = sanitizeRenderSettings({
			nodeSize: 2,
			labelSize: 2,
			edgeWidth: 3,
			labelZoom: 0.75,
			clusterLabelSize: 21,
			regions: { dilation: 28, blur: 8.1, bitmap: 512, edgeAlpha: 0.6, enabled: false },
			physics: { linkStrength: 2 },
		});
		assert.deepEqual(
			[s.nodeSize, s.labelSize, s.regions.dilation, s.edgeWidth, s.labelZoom, s.clusterLabelSize, s.regions.blur, s.regions.bitmap, s.regions.edgeAlpha, s.regions.enabled, s.physics.linkStrength],
			[2, 3, 20, 3, 0.75, 20, 10, 512, 0.6, false, 2],
		);
		assert.equal(s.sizeUnits, "world");
	});

	test("nested tuning clamps into range and an unknown depth mode is off", () => {
		const s = sanitizeRenderSettings({ regions: { blur: -5, bitmap: 999, edgeAlpha: 9 }, physics: { linkStrength: 99, gravity: 7, depthMode: "sideways" } });
		assert.deepEqual([s.regions.blur, s.regions.bitmap, s.regions.edgeAlpha], [10, 512, 1]);
		assert.deepEqual([s.physics.linkStrength, s.physics.gravity, s.physics.depthMode], [4, 0.48, "off"]);
	});

	test("region blur snaps to the ladder", () => {
		const blur = (v: unknown) => sanitizeRegionTuning({ blur: v }).blur;
		assert.deepEqual([3.7, 7.2, -5, 0].map(blur), [10, 10, 10, 10]);
		assert.equal(blur(999), 120);
		assert.equal(blur(99), 100);
	});

	test("regions are on unless explicitly disabled", () => {
		assert.equal(sanitizeRegionTuning({ enabled: "no" }).enabled, true);
		assert.equal(sanitizeRegionTuning({ enabled: false }).enabled, false);
	});

	test("physics sanitiser never throws and defaults invalid values", () => {
		assert.deepEqual(sanitizePhysicsTuning(null), DEFAULT_PHYSICS_TUNING);
		assert.deepEqual(sanitizePhysicsTuning({ depthMode: "radial", gravity: "x" }).depthMode, "radial");
		assert.equal(sanitizePhysicsTuning({ gravity: "x" }).gravity, DEFAULT_PHYSICS_TUNING.gravity);
	});

	test("sizes saved in another unit reset, and valid input comes back unchanged", () => {
		const s = sanitizeRenderSettings({ nodeSize: 6, labelSize: 8, regions: { dilation: 60 }, sizeUnits: "screen" });
		assert.deepEqual([s.nodeSize, s.labelSize, s.regions.dilation], [2, 3, 20]);
		const again = sanitizeRenderSettings(sanitizeRenderSettings({ sizeUnits: "world", nodeSize: 6, edgeWidth: 2, regions: { dilation: 60 }, physics: { depthMode: "vertical" } }));
		assert.equal(again.nodeSize, 6);
		assert.deepEqual(sanitizeRenderSettings(again), again);
	});

	test("a stale key drops silently and the input is not mutated", () => {
		const input = { sizeUnits: "world", arrowLength: 3, regions: { bitmap: 384 }, physics: { depthMode: "vertical" } };
		const before = JSON.stringify(input);
		const s = sanitizeRenderSettings(input);
		assert.equal("arrowLength" in s, false);
		assert.deepEqual([s.regions.bitmap, s.physics.depthMode], [384, "vertical"]);
		assert.equal(JSON.stringify(input), before);
	});
});

describe("KB-graph view settings", () => {
	test("defaults: group by domain, KB + open work only, no domain filter, depth anchor off", () => {
		assert.equal(DEFAULT_RENDER_SETTINGS.groupBy, "domain");
		assert.deepEqual(DEFAULT_RENDER_SETTINGS.layers, { work: true, archivedWork: false, denTopics: false });
		assert.equal(DEFAULT_RENDER_SETTINGS.domain, null);
		assert.equal(DEFAULT_RENDER_SETTINGS.physics.depthMode, "off");
	});

	test("groupBy accepts domain|section only", () => {
		assert.equal(sanitizeRenderSettings({ groupBy: "section" }).groupBy, "section");
		assert.equal(sanitizeRenderSettings({ groupBy: "folder" }).groupBy, "domain");
		assert.equal(sanitizeRenderSettings({ groupBy: 3 }).groupBy, "domain");
	});

	test("layers: booleans only, missing keys keep their default", () => {
		const s = sanitizeRenderSettings({ layers: { archivedWork: true, wikilinks: "yes", extra: true } });
		assert.deepEqual(s.layers, { work: true, archivedWork: true, denTopics: false }); // old files lack work: it defaults on
		assert.equal(sanitizeRenderSettings({ layers: { work: false } }).layers.work, false);
		assert.deepEqual(sanitizeRenderSettings({ layers: "all" }).layers, DEFAULT_RENDER_SETTINGS.layers);
	});

	test("domain filter: a trimmed non-empty string, else null", () => {
		assert.equal(sanitizeRenderSettings({ domain: " acme " }).domain, "acme");
		assert.equal(sanitizeRenderSettings({ domain: "" }).domain, null);
		assert.equal(sanitizeRenderSettings({ domain: 7 }).domain, null);
		assert.equal(sanitizeRenderSettings({ domain: "x".repeat(200) }).domain, null);
	});

	test("the live and private view fields survive a round trip", () => {
		const full = sanitizeRenderSettings({
			groupBy: "section",
			layers: { work: false, archivedWork: true, denTopics: true },
			domain: "wolfpack",
			live: { enabled: false, subagentFadeSec: 30, trailSec: 20, intensity: 3, motion: "always", memory: false, homeSpring: 2, subPull: 0.5 },
			privateView: true,
			depArrows: true,
		});
		assert.deepEqual(sanitizeRenderSettings(full), full);
		assert.equal(full.live.motion, "always");
		assert.equal(full.privateView, true);
		assert.equal(full.depArrows, true);
	});
});
