// Pure: what the context chip says. No I/O, no React.
import type { ThreadContext } from "@wolfpack/protocol";
import { formatTokens } from "../../../shared/ui/format-tokens";

export interface ContextView {
	/** "38k tokens · 19%", or just the tokens when the window is unknown. */
	label: string;
	/** Whole percent of the window, null when the window is unknown. */
	percent: number | null;
	/** Past the size where the wolf starts a background compaction: the chip turns amber. */
	warn: boolean;
}

export function contextView(ctx: Pick<ThreadContext, "tokens" | "window" | "startAt">): ContextView {
	const percent = ctx.window ? Math.round((ctx.tokens / ctx.window) * 100) : null;
	const tokens = `${formatTokens(ctx.tokens)} tokens`;
	return { label: percent === null ? tokens : `${tokens} · ${percent}%`, percent, warn: ctx.startAt !== undefined && ctx.tokens > ctx.startAt };
}
