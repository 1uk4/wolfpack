import { LOAD_HISTORY_MS, LOAD_HISTORY_POINTS, type LoadPoint } from "@wolfpack/protocol";

export function createLoadRing(now: () => number) {
  const points: LoadPoint[] = [];
  const trim = () => {
    const from = now() - LOAD_HISTORY_MS;
    while (points.length && (points.length > LOAD_HISTORY_POINTS || points[0]!.at < from)) points.shift();
  };
  return {
    add(p: LoadPoint): void {
      points.push(p);
      trim();
    },
    list(): LoadPoint[] {
      trim();
      return [...points];
    },
  };
}
