// Pure: the status panel's collapsed summary line. No I/O, no React.
import type { ThreadContext } from "@wolfpack/protocol";
import type { FeatureModel } from "./feature-progress";
import { contextView } from "./thread-context";

/** The collapsed summary: compacting replaces the percentage; no feature (home thread) drops that part. */
export function statusSummary(i: { context: ThreadContext | null; feature: FeatureModel | null; pinCount: number }): string {
	const percent = i.context ? contextView(i.context).percent : null;
	const ctx = i.context?.compacting ? "Compacting" : percent === null ? "Context unknown" : `${percent}% context`;
	const pins = i.pinCount === 0 ? "no pins" : `${i.pinCount} ${i.pinCount === 1 ? "pin" : "pins"}`;
	return [ctx, i.feature ? `${i.feature.shipped}/${i.feature.total} tasks done` : null, pins].filter((x) => x !== null).join(" · ");
}
