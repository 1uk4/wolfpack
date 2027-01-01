import type { LoadMachine } from "./pack-load";

/** Review data for the sidebar machine list: set localStorage `wolfpack:pack-sample` = "1" to show it instead of the hub's presence. */
export const PACK_SAMPLE_KEY = "wolfpack:pack-sample";
const w = (name: string, rssMb: number, memShare: number, tokens: number, usd: number) => ({ name, online: true, rssMb, memShare, tokens, usd });
export const PACK_SAMPLE: LoadMachine[] = [
  {
    id: "a",
    name: "laptop",
    online: true,
    cpuPct: 35,
    memPct: 52,
    memTotalMb: 16_384,
    loadPct: 52,
    diskPct: 40,
    heat: "ok",
    diskHeat: "ok",
    wolves: [w("bear", 1600, 10, 1_240_000, 3.1), w("fox", 700, 4, 90_000, 0.2)],
  },
  {
    id: "b",
    name: "server",
    online: true,
    cpuPct: 20,
    memPct: 45,
    memTotalMb: 8192,
    loadPct: 45,
    diskPct: 93,
    heat: "ok",
    diskHeat: "hot",
    wolves: [w("ash", 2100, 26, 610_000, 1.5)],
  },
  {
    id: "c",
    name: "desktop",
    online: true,
    cpuPct: 92,
    memPct: 74,
    memTotalMb: 8192,
    loadPct: 92,
    diskPct: 30,
    heat: "hot",
    diskHeat: "ok",
    wolves: [w("owl", 3000, 37, 300_000, 0.8)],
  },
];

/** A made-up 3-minute load line per sample machine (1 s live readings ending at `now`), so review shots show the graphs. */
export function sampleHistory(now: number): Record<string, { at: number; cpuPct: number; memPct: number; live: true }[]> {
  const base: Record<string, number> = { a: 50, b: 45, c: 88 };
  const out: Record<string, { at: number; cpuPct: number; memPct: number; live: true }[]> = {};
  for (const [id, b] of Object.entries(base)) {
    out[id] = Array.from({ length: 180 }, (_, i) => ({
      at: now - (179 - i) * 1000,
      cpuPct: Math.max(5, Math.min(99, Math.round(b + Math.sin(i * 0.1 + b) * 10 + Math.cos(i * 0.042) * 6))),
      memPct: b,
      live: true as const,
    }));
  }
  return out;
}
