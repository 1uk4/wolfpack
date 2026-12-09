// Pure: the status panel's collapsed summary line. No I/O, no React.
import type { ThreadContext } from "@wolfpack/protocol";
import type { FeatureModel } from "./feature-progress";
import { formatTokens } from "../../../shared/ui/format-tokens";

/** Summary tokens: whole thousands below a million ("184k", not "184.2k"); millions keep the shared format ("1M", "1.2M"). */
const short = (n: number): string => (n >= 1_000 && n < 999_500 ? `${Math.round(n / 1_000)}k` : formatTokens(n));

/** The collapsed summary: tokens used / window ("150k / 1M"), just the used tokens without a window, "Compacting" while compacting; no feature (home thread) drops that part. */
export function statusSummary(i: { context: ThreadContext | null; feature: FeatureModel | null; pinCount: number }): string {
	const c = i.context;
	const ctx = !c ? "Context unknown" : c.compacting ? "Compacting" : c.window ? `${short(c.tokens)} / ${short(c.window)}` : `${short(c.tokens)} tokens`;
	const pins = i.pinCount === 0 ? "no pins" : `${i.pinCount} ${i.pinCount === 1 ? "pin" : "pins"}`;
	return [ctx, i.feature ? `${i.feature.shipped}/${i.feature.total} tasks done` : null, pins].filter((x) => x !== null).join(" · ");
}
