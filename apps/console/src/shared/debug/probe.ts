import type { DebugRecord } from "@wolfpack/debug";

export type Fact = Omit<DebugRecord, "v" | "src">;
export type Probe = (emit: (fact: Fact) => void) => void;

export const observe = (type: string, on: (entry: PerformanceEntry) => void): void => {
  new PerformanceObserver((list) => list.getEntries().forEach(on)).observe({ type, buffered: true });
};
export const at = (entry: PerformanceEntry): number => performance.timeOrigin + entry.startTime;
