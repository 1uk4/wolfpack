/** Owner thresholds (23 Dec): amber at 70%, red at 90%. */
export type Heat = "ok" | "warm" | "hot";
export const heatOf = (pct: number | undefined): Heat => (pct === undefined ? "ok" : pct >= 90 ? "hot" : pct >= 70 ? "warm" : "ok");
