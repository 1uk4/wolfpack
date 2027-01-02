// Pure: the status panel's collapsed summary line. No I/O, no React.
import type { FeatureModel } from "./feature-progress";

/** The collapsed summary's parts: the feature's tasks (null on a home thread) and the pin count. Context is in the thread header. */
export function statusParts(i: { feature: FeatureModel | null; pinCount: number }): { tasks: string | null; pins: string } {
  const pins = i.pinCount === 0 ? "no pins" : `${i.pinCount} ${i.pinCount === 1 ? "pin" : "pins"}`;
  return { tasks: i.feature ? `${i.feature.shipped}/${i.feature.total} tasks done` : null, pins };
}

/** The collapsed summary as one line: the parts joined with " · "; no feature (home thread) drops the tasks part. */
export function statusSummary(i: { feature: FeatureModel | null; pinCount: number }): string {
  const p = statusParts(i);
  return [p.tasks, p.pins].filter((x) => x !== null).join(" · ");
}
