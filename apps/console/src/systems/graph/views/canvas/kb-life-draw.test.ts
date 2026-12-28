/** The memory dots belong to wolves and nodes: nothing is drawn at the layout centre; waiting entries orbit their own wolf; filed ones fly to their node. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyKbLife, type KbFlight, type KbLife } from "../../model/live/kb-life.ts";
import { drawKbLife, flightPos, type KbDrawHost } from "./kb-life-draw.ts";

const NODES: Record<string, { x: number; y: number }> = { "dom:acme": { x: -4000, y: 4000 } };
const host: KbDrawHost = {
  nodePos: (id) => NODES[id] ?? null,
  hasNode: (id) => id in NODES,
  nodeColor: () => undefined,
  colors: { node: "#999", label: "#fff", hoverText: "#fff" },
  fontFamily: "sans-serif",
};
const WOLVES: Record<string, { x: number; y: number; r: number; color: string; alpha: number }> = {
  alpha: { x: 5000, y: -3000, r: 10, color: "#0f0", alpha: 1 },
  beta: { x: -6000, y: -5000, r: 10, color: "#00f", alpha: 1 },
};

const flight = (id: string, wolf: string, over: Partial<KbFlight> = {}): KbFlight => ({
  id,
  wolf,
  domain: "acme",
  stage: "wait",
  queuedAt: 0,
  at: 0,
  endAt: 0,
  slot: 0,
  ...over,
});

function paint(flights: KbFlight[]) {
  const arcs: { x: number; y: number }[] = [];
  const texts: { text: string; x: number; y: number }[] = [];
  const ctx = new Proxy(
    {
      arc: (x: number, y: number) => arcs.push({ x, y }),
      fillText: (text: string, x: number, y: number) => texts.push({ text, x, y }),
    },
    { get: (t, p) => (p in t ? (t as never)[p] : () => ({ addColorStop() {} })), set: () => true },
  ) as unknown as CanvasRenderingContext2D;
  const kb: KbLife = { ...emptyKbLife(0, true), flights };
  drawKbLife(ctx, kb, host, (n) => WOLVES[n], 1, 0, true, null, 1);
  return { arcs, texts };
}
const near = (p: { x: number; y: number }, q: { x: number; y: number }, d: number) => Math.hypot(p.x - q.x, p.y - q.y) <= d;

describe("waiting memory entries", () => {
  it("shows the amber glow round the domain being filed into and the dots round their wolf, nothing elsewhere", () => {
    const { arcs } = paint([flight("t1", "alpha")]);
    assert.equal(arcs.filter((a) => near(a, NODES["dom:acme"]!, 0.1)).length, 1);
    assert.equal(arcs.filter((a) => near(a, WOLVES.alpha!, 30)).length, 1);
    assert.equal(arcs.length, 2);
  });

  it("counts each wolf's entries past the cap beside that wolf", () => {
    const many = (wolf: string, n: number) => Array.from({ length: n }, (_, i) => flight(`${wolf}${i}`, wolf, { slot: i, domain: "unknown" }));
    const { arcs, texts } = paint([...many("alpha", 9), ...many("beta", 7)]);
    assert.equal(arcs.length, 12); // six dots each, and no glow for a domain the map does not have
    assert.deepEqual(
      texts.map((t) => [t.text, near(t, t.text === "+3" ? WOLVES.alpha! : WOLVES.beta!, 50)]),
      [
        ["+3", true],
        ["+1", true],
      ],
    );
  });

  it("draws nothing for an unfiled entry whose wolf is not on the map", () => {
    const { arcs, texts } = paint([flight("t1", "gamma", { domain: "unknown" })]);
    assert.deepEqual([arcs, texts], [[], []]);
  });
});

describe("a filed entry's flight", () => {
  const body = { x: 100, y: 100, r: 10 };
  const target = { x: 500, y: 300 };
  const place = flight("t1", "alpha", { stage: "place", at: 0, endAt: 1000 });

  it("starts on its wolf's orbit and ends at its node", () => {
    const from = flightPos(place, { body, target }, 0, 1, true)!;
    assert.ok(Math.abs(Math.hypot(from.x - 100, from.y - 100) - 24) < 1e-6, `starts at ${from.x},${from.y}`);
    assert.deepEqual(flightPos(place, { body, target }, 1000, 1, true), target);
  });

  it("starts at the domain node with no wolf on the map", () => {
    assert.deepEqual(flightPos(place, { domain: { x: 7, y: 8 }, target }, 0, 1, true), { x: 7, y: 8 });
  });

  it("stays at its wolf when the map has neither its node nor its domain", () => {
    const at = flightPos(place, { body, target: null }, 1000, 1, true)!;
    assert.ok(Math.abs(Math.hypot(at.x - 100, at.y - 100) - 24) < 1e-6);
  });

  it("a graduation starts at its feature's node", () => {
    const g = flight("g", "alpha", { stage: "queued", graduated: true });
    assert.deepEqual(flightPos(g, { body, node: { x: 40, y: 50 } }, 0, 1, true), { x: 40, y: 50 });
  });
});
