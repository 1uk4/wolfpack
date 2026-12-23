// Pure: the status panel's collapsed summary line. No I/O, no React.
import type { ThreadContext } from "@wolfpack/protocol";
import type { FeatureModel } from "./feature-progress";
import { formatTokens } from "../../../shared/ui/format-tokens";

/** Summary tokens: whole thousands below a million ("184k", not "184.2k"); millions keep the shared format ("1M", "1.2M"). */
const short = (n: number): string => (n >= 1_000 && n < 999_500 ? `${Math.round(n / 1_000)}k` : formatTokens(n));

/** The collapsed summary's three parts: tokens used / window ("150k / 1M"), just the used tokens without a window, "Compacting" while compacting; the feature's tasks (null on a home thread); the pin count. */
export function statusParts(i: { context: ThreadContext | null; feature: FeatureModel | null; pinCount: number }): {
  context: string;
  tasks: string | null;
  pins: string;
} {
  const c = i.context;
  const context = !c ? "Context unknown" : c.compacting ? "Compacting" : c.window ? `${short(c.tokens)} / ${short(c.window)}` : `${short(c.tokens)} tokens`;
  const pins = i.pinCount === 0 ? "no pins" : `${i.pinCount} ${i.pinCount === 1 ? "pin" : "pins"}`;
  return { context, tasks: i.feature ? `${i.feature.shipped}/${i.feature.total} tasks done` : null, pins };
}

/** The collapsed summary as one line: the parts joined with " · "; no feature (home thread) drops the tasks part. */
export function statusSummary(i: { context: ThreadContext | null; feature: FeatureModel | null; pinCount: number }): string {
  const p = statusParts(i);
  return [p.context, p.tasks, p.pins].filter((x) => x !== null).join(" · ");
}
