/** The cluster-region bitmap: sizing, painting, blur on premultiplied floats, anchors and the rebuild cadence (no DOM). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  blitRegions,
  blurPremultiplied,
  buildRegionBitmap,
  paintRegions,
  planRegionBitmap,
  regionAnchors,
  regionRebuildDue,
  toStraightRgba,
} from "./region-bitmap.ts";

const P = { dilation: 20, blur: 40, bitmap: 256, edgeAlpha: 0.2, enabled: true };

function recorder() {
  const calls: [string, ...number[]][] = [];
  const ctx = new Proxy(
    {},
    {
      get:
        (_t, name: string) =>
        (...args: unknown[]) => {
          calls.push([name, ...(args.filter((a) => typeof a === "number") as number[])]);
        },
      set: () => true,
    },
  );
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe("planRegionBitmap degenerate input", () => {
  test("one point with no padding still gets a finite, positive bitmap", () => {
    const plan = planRegionBitmap([{ x: 5, y: 5 }], { dilation: 0, blur: 0, bitmap: 256 });
    assert.ok(plan && Number.isFinite(plan.cell) && plan.cell > 0 && plan.w >= 1 && plan.h >= 1);
  });
});

describe("planRegionBitmap", () => {
  test("pads the extent by dilation + 2 blur and maps the longest span to the bitmap size", () => {
    const plan = planRegionBitmap(
      [
        { x: 0, y: 0 },
        { x: 100, y: 50 },
      ],
      P,
    )!;
    assert.equal(plan.x, -100);
    assert.equal(plan.y, -100);
    assert.equal(plan.w, 256);
    assert.equal(plan.h, 214); // ceil(250 * 256 / 300)
    assert.ok(Math.abs(plan.cell - 300 / 256) < 1e-12);
  });

  test("is null when there is nothing to paint", () => {
    assert.equal(planRegionBitmap([], P), null);
  });
});

describe("paintRegions", () => {
  const at: Record<string, { x: number; y: number }> = { a: { x: 0, y: 0 }, b: { x: 50, y: 0 }, c: { x: 90, y: 40 } };
  const plan = { x: -100, y: -100, w: 256, h: 214, cell: 300 / 256 };
  const run = (visible: ReadonlySet<string> | null) => {
    const r = recorder();
    paintRegions(r.ctx, plan, {
      clusters: [{ id: "k", label: null, members: ["a", "b", "c"], color: "#ff0000" }],
      subClusters: [],
      edges: [{ from: "a", to: "b" }],
      nodeAt: (id) => at[id],
      visible,
      dilation: 20,
    });
    return r.calls;
  };

  test("strokes intra-cluster edges and gives a disc only to members no stroke touched", () => {
    const calls = run(null);
    const arcs = calls.filter((c) => c[0] === "arc");
    assert.equal(arcs.length, 1);
    assert.deepEqual(arcs[0]!.slice(1, 4), [90, 40, 20]);
    assert.ok(calls.some((c) => c[0] === "moveTo" && c[1] === 0 && c[2] === 0));
    assert.ok(calls.some((c) => c[0] === "lineTo" && c[1] === 50 && c[2] === 0));
  });

  test("leaves hidden members out", () => {
    const arcs = run(new Set(["a", "b"])).filter((c) => c[0] === "arc");
    assert.equal(arcs.length, 0);
  });
});

describe("blur on premultiplied floats", () => {
  const SIZE = 21;
  const dot = () => {
    const px = new Uint8ClampedArray(SIZE * SIZE * 4);
    const i = (10 * SIZE + 10) * 4;
    px.set([255, 255, 255, 255], i);
    return px;
  };
  const alphaAt = (planes: Float32Array, x: number, y: number) => planes[(y * SIZE + x) * 4 + 3]!;

  test("spreads one pixel without losing mass", () => {
    const out = blurPremultiplied(dot(), SIZE, SIZE, 2, 3);
    let sum = 0;
    for (let i = 3; i < out.length; i += 4) sum += out[i]!;
    assert.ok(Math.abs(sum - 255) < 1e-3, `sum ${sum}`);
    assert.ok(alphaAt(out, 10, 10) < 255 && alphaAt(out, 10, 10) > 0);
    assert.ok(alphaAt(out, 11, 10) > 0);
    assert.equal(alphaAt(out, 0, 0), 0);
  });

  test("radius 0 copies the input", () => {
    const out = blurPremultiplied(dot(), SIZE, SIZE, 0, 3);
    assert.equal(alphaAt(out, 10, 10), 255);
    assert.equal(alphaAt(out, 11, 10), 0);
  });

  test("edgeAlpha scales the alpha once and un-premultiplies the colour", () => {
    const premult = Float32Array.from([200, 0, 0, 200]); // red at alpha 200
    assert.deepEqual([...toStraightRgba(premult, 0.5)], [255, 0, 0, 100]);
  });
});

describe("regionAnchors", () => {
  const at: Record<string, { x: number; y: number }> = { a: { x: 0, y: 0 }, b: { x: 100, y: 40 }, c: { x: 999, y: 999 } };
  test("centres on the visible members, and skips a cluster with none", () => {
    const meta = regionAnchors(
      [
        { id: "k", label: "Alpha", members: ["a", "b", "c"], color: "#00ff00" },
        { id: "gone", label: "Gone", members: ["c"], color: "#0000ff" },
      ],
      (id) => at[id],
      new Set(["a", "b"]),
      (s) => s.length * 5,
    );
    assert.equal(meta.length, 1);
    assert.deepEqual([meta[0]!.id, meta[0]!.cx, meta[0]!.cy, meta[0]!.lines], ["k", 50, 20, ["Alpha"]]);
  });

  test("an unlabelled cluster has no lines", () => {
    const meta = regionAnchors(
      [{ id: "k", label: null, members: ["a"], color: "#00ff00" }],
      (id) => at[id],
      null,
      (s) => s.length,
    );
    assert.equal(meta[0]!.lines, null);
  });
});

describe("buildRegionBitmap and blit", () => {
  test("paints, blurs and scales the alpha by edgeAlpha, returning the world rect", () => {
    let written: Uint8ClampedArray | null = null;
    const makeCanvas = (w: number, h: number) => ({
      canvas: { width: w, height: h } as unknown as HTMLCanvasElement,
      ctx: {
        ...recorder().ctx,
        setTransform() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        arc() {},
        fill() {},
        clearRect() {},
        getImageData: (_x: number, _y: number, cw: number, ch: number) => {
          const data = new Uint8ClampedArray(cw * ch * 4);
          data.set([255, 0, 0, 255], ((ch >> 1) * cw + (cw >> 1)) * 4);
          return { data, width: cw, height: ch };
        },
        putImageData: (img: { data: Uint8ClampedArray }) => {
          written = img.data;
        },
      } as unknown as CanvasRenderingContext2D,
    });
    const out = buildRegionBitmap(
      {
        clusters: [{ id: "k", label: null, members: ["a"], color: "#ff0000" }],
        subClusters: [],
        edges: [],
        nodeAt: () => ({ x: 0, y: 0 }),
        visible: null,
        tuning: { ...P, bitmap: 128, blur: 0 },
      },
      makeCanvas,
    )!;
    assert.ok(out.rect.w > 0 && out.rect.h > 0);
    const max = Math.max(...Array.from(written!).filter((_, i) => i % 4 === 3));
    assert.equal(max, 51); // 255 * 0.2
  });

  test("is null when regions are switched off", () => {
    const out = buildRegionBitmap(
      {
        clusters: [{ id: "k", label: null, members: ["a"], color: "#ff0000" }],
        subClusters: [],
        edges: [],
        nodeAt: () => ({ x: 0, y: 0 }),
        visible: null,
        tuning: { ...P, enabled: false },
      },
      () => {
        throw new Error("no canvas needed");
      },
    );
    assert.equal(out, null);
  });

  test("blit upscales with smoothing at the given alpha", () => {
    const r = recorder();
    blitRegions(r.ctx, { width: 4, height: 4 } as unknown as HTMLCanvasElement, { x: -100, y: -50, w: 300, h: 200 }, 0.5);
    assert.deepEqual(r.calls.find((c) => c[0] === "drawImage")!.slice(1), [-100, -50, 300, 200]);
  });
});

describe("regionRebuildDue", () => {
  test("rebuilds at rest and at settle, and only every few frames while the sim runs", () => {
    assert.equal(regionRebuildDue({ builtVersion: 3, geoVersion: 3, simActive: false, framesSince: 99 }), false);
    assert.equal(regionRebuildDue({ builtVersion: 2, geoVersion: 3, simActive: false, framesSince: 0 }), true);
    assert.equal(regionRebuildDue({ builtVersion: 2, geoVersion: 3, simActive: true, framesSince: 1 }), false);
    assert.equal(regionRebuildDue({ builtVersion: 2, geoVersion: 3, simActive: true, framesSince: 6 }), true);
  });
});
