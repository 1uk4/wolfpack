/** Graph render settings: the ladders, the log sliders, the tuning sanitisers and the whole-settings sanitiser (the contract shared with the hub prefs). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as settingsBarrel from "./render-settings.ts";
import {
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
  REGION_BITMAP_OPTIONS,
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
} from "./render-settings.ts";

/** Sanitise a partial settings object that is already stamped as world units. */
const asWorld = (partial: object) => sanitizeRenderSettings({ sizeUnits: "world", ...partial });
const allLadders = [
  NODE_SIZE_LADDER,
  EDGE_WIDTH_LADDER,
  LABEL_SIZE_LADDER,
  CLUSTER_LABEL_SIZE_LADDER,
  LABEL_ZOOM_LADDER,
  REGION_DILATION_LADDER,
  REGION_BLUR_LADDER,
  REGION_EDGE_ALPHA_LADDER,
];

describe("render-settings barrel", () => {
  test("keeps the export names the console already imports", () => {
    assert.deepEqual([...REGION_BITMAP_OPTIONS], [128, 192, 256, 384, 512]);
    const missing = [
      "DEFAULT_RENDER_SETTINGS",
      "sanitizeRenderSettings",
      "snapToLadder",
      "toSliderPosition",
      "sanitizeLiveSettings",
      "DEFAULT_LIVE_SETTINGS",
    ].filter((name) => !(name in settingsBarrel));
    assert.deepEqual(missing, []);
  });
});

describe("ladders", () => {
  test("each ladder has 11 clean stops with its default on stop 5", () => {
    for (const ladder of allLadders) {
      assert.equal(ladder.length, 11);
      assert.deepEqual(
        ladder.filter((v) => !Number.isInteger(v * 40)),
        [],
        "stops must be multiples of 1/40",
      );
    }
    const onStopFive: Array<[readonly number[], number]> = [
      [NODE_SIZE_LADDER, DEFAULT_RENDER_SETTINGS.nodeSize],
      [EDGE_WIDTH_LADDER, DEFAULT_RENDER_SETTINGS.edgeWidth],
      [LABEL_ZOOM_LADDER, DEFAULT_RENDER_SETTINGS.labelZoom],
      [LABEL_SIZE_LADDER, DEFAULT_RENDER_SETTINGS.labelSize],
      [CLUSTER_LABEL_SIZE_LADDER, DEFAULT_RENDER_SETTINGS.clusterLabelSize],
      [REGION_DILATION_LADDER, DEFAULT_REGION_TUNING.dilation],
    ];
    for (const [ladder, fallback] of onStopFive) assert.equal(ladder[5], fallback);
  });

  test("snapToLadder takes the nearest stop, the lower one on a tie, and clamps outside the ladder", () => {
    const cases: Array<[number, number]> = [
      [2.4, 2],
      [3.6, 4],
      [0.66, 0.75],
      [1.25, 1],
      [500, 12],
      [-3, 0.25],
    ];
    assert.deepEqual(
      cases.map(([input]) => snapToLadder(input, NODE_SIZE_LADDER)),
      cases.map(([, want]) => want),
    );
  });

  test("the slider position of a stop is ten times its index, and rounds back clamped", () => {
    assert.equal(toLadderPosition(NODE_SIZE_LADDER[4]!, NODE_SIZE_LADDER), 40);
    assert.equal(fromLadderPosition(-50, NODE_SIZE_LADDER), NODE_SIZE_LADDER[0]);
    assert.equal(fromLadderPosition(300, NODE_SIZE_LADDER), NODE_SIZE_LADDER.at(-1));
    assert.equal(fromLadderPosition(52, NODE_SIZE_LADDER), NODE_SIZE_LADDER[5]);
    assert.equal(fromLadderPosition(66, NODE_SIZE_LADDER), NODE_SIZE_LADDER[7]);
  });

  test("the label zoom reads as a multiple of the default", () => {
    assert.deepEqual([0.5, 0.75, 0.0625, 1].map(labelZoomDisplay), ["1×", "1.5×", "0.13×", "2×"]);
  });
});

describe("log sliders", () => {
  test("the geometric middle of the range sits at 50 and positions invert back to values", () => {
    assert.equal(toSliderPosition(240, 120, 480), 50);
    assert.ok(Math.abs(fromSliderPosition(50, 120, 480) - 240) < 1e-9);
    const there = toSliderPosition(7, 1, 100);
    assert.ok(Math.abs(fromSliderPosition(there, 1, 100) - 7) < 1e-9);
  });

  test("a zero or negative value sits at position 0 instead of going NaN", () => {
    assert.equal(toSliderPosition(0, 120, 480), 0);
    assert.equal(toSliderPosition(-4, 120, 480), 0);
  });

  test("every physics default sits within 0.6 of the slider middle", () => {
    const d = DEFAULT_PHYSICS_TUNING;
    const positions = [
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
    assert.deepEqual(
      positions.filter((p) => Math.abs(p - 50) >= 0.6),
      [],
    );
  });

  test("the off variants map 0 to position 0 and back", () => {
    const { min, max } = CLUSTER_PULL_RANGE;
    assert.equal(toOffSliderPosition(0, min, max), 0);
    assert.equal(fromOffSliderPosition(0, min, max), 0);
    const roundTrip = fromOffSliderPosition(toOffSliderPosition(0.3, min, max), min, max);
    assert.ok(Math.abs(roundTrip - 0.3) < 1e-9);
  });
});

describe("sanitizeRenderSettings", () => {
  test("input that is not an object gives the defaults", () => {
    const results = [null, undefined, "nonsense", 7].map((junk) => sanitizeRenderSettings(junk));
    for (const result of results) assert.deepEqual(result, DEFAULT_RENDER_SETTINGS);
  });

  test("the defaults are the documented ones", () => {
    const { sizeUnits, nodeSize, edgeWidth, labelZoom, labelSize, clusterLabels, clusterLabelSize, regions } = DEFAULT_RENDER_SETTINGS;
    assert.deepEqual(
      { sizeUnits, nodeSize, edgeWidth, labelZoom, labelSize, clusterLabels, clusterLabelSize },
      { sizeUnits: "world", nodeSize: 2, edgeWidth: 1, labelZoom: 0.5, labelSize: 3, clusterLabels: true, clusterLabelSize: 14 },
    );
    assert.deepEqual(regions, { dilation: 20, blur: 40, bitmap: 256, edgeAlpha: 0.2, enabled: true });
  });

  test("ladder fields snap to a stop and wrong types fall back to the default", () => {
    assert.equal(asWorld({ nodeSize: 70 }).nodeSize, 12);
    assert.equal(asWorld({ edgeWidth: -1 }).edgeWidth, 0.1);
    assert.equal(asWorld({ labelZoom: 40 }).labelZoom, 3);
    assert.equal(asWorld({ labelSize: "large" }).labelSize, 3);
    assert.equal(asWorld({ clusterLabelSize: {} }).clusterLabelSize, 14);
    assert.equal(asWorld({ clusterLabels: 1 }).clusterLabels, true);
    assert.deepEqual(
      [22, 500, 2].map((v) => asWorld({ clusterLabelSize: v }).clusterLabelSize),
      [20, 28, 7],
    );
    const low = asWorld({ nodeSize: 0.3, edgeWidth: 0.1, labelSize: 0.3 });
    assert.deepEqual([low.nodeSize, low.edgeWidth, low.labelSize], [0.25, 0.1, 0.5]);
  });

  test("a pre-world-units file resets only the sizes whose meaning changed", () => {
    const migrated = sanitizeRenderSettings({
      nodeSize: 2,
      labelSize: 2,
      edgeWidth: 3,
      labelZoom: 0.75,
      clusterLabelSize: 21,
      regions: { dilation: 28, blur: 8.1, bitmap: 512, edgeAlpha: 0.6, enabled: false },
      physics: { linkStrength: 2 },
    });
    assert.equal(migrated.sizeUnits, "world");
    assert.deepEqual(
      { nodeSize: migrated.nodeSize, labelSize: migrated.labelSize, dilation: migrated.regions.dilation },
      { nodeSize: 2, labelSize: 3, dilation: 20 },
    );
    assert.deepEqual(
      {
        edgeWidth: migrated.edgeWidth,
        labelZoom: migrated.labelZoom,
        clusterLabelSize: migrated.clusterLabelSize,
        linkStrength: migrated.physics.linkStrength,
      },
      { edgeWidth: 3, labelZoom: 0.75, clusterLabelSize: 20, linkStrength: 2 },
    );
    assert.deepEqual({ ...migrated.regions, dilation: 0 }, { dilation: 0, blur: 10, bitmap: 512, edgeAlpha: 0.6, enabled: false });
  });

  test("nested tuning is clamped into range and an unknown depth mode means off", () => {
    const s = sanitizeRenderSettings({ regions: { blur: -9, bitmap: 5000, edgeAlpha: 4 }, physics: { linkStrength: 50, gravity: 3, depthMode: "diagonal" } });
    assert.deepEqual([s.regions.blur, s.regions.bitmap, s.regions.edgeAlpha], [10, 512, 1]);
    assert.deepEqual([s.physics.linkStrength, s.physics.gravity, s.physics.depthMode], [4, 0.48, "off"]);
  });

  test("region blur snaps onto its ladder", () => {
    const blurOf = (v: unknown) => sanitizeRegionTuning({ blur: v }).blur;
    assert.deepEqual([4, 8, -1, 0].map(blurOf), [10, 10, 10, 10]);
    assert.deepEqual([500, 97].map(blurOf), [120, 100]);
  });

  test("regions stay enabled unless explicitly switched off", () => {
    assert.equal(sanitizeRegionTuning({ enabled: "no" }).enabled, true);
    assert.equal(sanitizeRegionTuning({ enabled: false }).enabled, false);
  });

  test("the physics sanitiser tolerates anything and defaults what is invalid", () => {
    assert.deepEqual(sanitizePhysicsTuning(null), DEFAULT_PHYSICS_TUNING);
    const partial = sanitizePhysicsTuning({ depthMode: "radial", gravity: "heavy" });
    assert.equal(partial.depthMode, "radial");
    assert.equal(partial.gravity, DEFAULT_PHYSICS_TUNING.gravity);
  });

  test("sizes saved in another unit reset, and clean input is a fixed point", () => {
    const legacy = sanitizeRenderSettings({ nodeSize: 6, labelSize: 8, regions: { dilation: 60 }, sizeUnits: "screen" });
    assert.deepEqual([legacy.nodeSize, legacy.labelSize, legacy.regions.dilation], [2, 3, 20]);
    const clean = asWorld({ nodeSize: 6, edgeWidth: 2, regions: { dilation: 60 }, physics: { depthMode: "vertical" } });
    assert.equal(clean.nodeSize, 6);
    assert.deepEqual(sanitizeRenderSettings(clean), clean);
  });

  test("an obsolete key is dropped and the caller's object is left untouched", () => {
    const stored = { sizeUnits: "world", arrowLength: 9, regions: { bitmap: 384 }, physics: { depthMode: "vertical" } };
    const snapshot = JSON.stringify(stored);
    const result = sanitizeRenderSettings(stored);
    assert.equal("arrowLength" in result, false);
    assert.deepEqual([result.regions.bitmap, result.physics.depthMode], [384, "vertical"]);
    assert.equal(JSON.stringify(stored), snapshot);
  });
});

describe("KB-graph view settings", () => {
  test("defaults: group by domain, KB plus open work only, no domain filter, depth anchor off", () => {
    assert.equal(DEFAULT_RENDER_SETTINGS.groupBy, "domain");
    assert.deepEqual(DEFAULT_RENDER_SETTINGS.layers, { work: true, workspaces: true });
    assert.deepEqual([DEFAULT_RENDER_SETTINGS.domains, DEFAULT_RENDER_SETTINGS.wolves], [null, null]);
    assert.equal(DEFAULT_RENDER_SETTINGS.physics.depthMode, "off");
  });

  test("groupBy accepts only domain or section", () => {
    const groupOf = (v: unknown) => sanitizeRenderSettings({ groupBy: v }).groupBy;
    assert.deepEqual([groupOf("section"), groupOf("folder"), groupOf(3)], ["section", "domain", "domain"]);
  });

  test("layers take booleans only and a missing key keeps its default", () => {
    const mixed = sanitizeRenderSettings({ layers: { archivedWork: true, denTopics: true, workspaces: "yes", extra: true } });
    assert.deepEqual(mixed.layers, { work: true, workspaces: true });
    assert.equal(sanitizeRenderSettings({ layers: { work: false } }).layers.work, false);
    assert.deepEqual(sanitizeRenderSettings({ layers: "all" }).layers, DEFAULT_RENDER_SETTINGS.layers);
  });

  test("domains and wolves are trimmed, deduplicated name lists, otherwise null; a saved single domain migrates to [domain]", () => {
    const domainsOf = (v: unknown) => sanitizeRenderSettings(v).domains;
    assert.deepEqual(domainsOf({ domains: [" acme ", "acme", "", 7, "wp"] }), ["acme", "wp"]);
    assert.deepEqual([domainsOf({ domains: [] }), domainsOf({ domains: "acme" }), domainsOf({ domains: ["y".repeat(300)] })], [null, null, null]);
    assert.deepEqual([domainsOf({ domain: "  acme  " }), domainsOf({ domain: "" }), domainsOf({ domain: 7 })], [["acme"], null, null]);
    assert.deepEqual(domainsOf({ domain: "old", domains: ["new"] }), ["new"]);
    assert.deepEqual(sanitizeRenderSettings({ wolves: ["alpha", "alpha", "beta"] }).wolves, ["alpha", "beta"]);
  });

  test("the live and private view fields survive a round trip", () => {
    const saved = sanitizeRenderSettings({
      groupBy: "section",
      layers: { work: false, workspaces: false },
      domains: ["wolfpack"],
      wolves: ["alpha"],
      live: { enabled: false, subagentFadeSec: 30, trailSec: 20, intensity: 3, motion: "off", memory: false, home: true, homeSpring: 2, subPull: 0.5 },
      privateView: true,
      depArrows: true,
    });
    assert.deepEqual(sanitizeRenderSettings(saved), saved);
    assert.deepEqual([saved.live.motion, saved.privateView, saved.depArrows], ["off", true, true]);
  });
});
