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

export type TurnState = "idle" | "working" | "waiting";

/** The chip's turn state. Waiting on the owner wins; else working when this tab runs a turn or the server says busy. */
export function turnState(i: { running: boolean; serverStatus?: "idle" | "busy" | "needs-you" | undefined; pendingCards: boolean }): TurnState {
  if (i.pendingCards || i.serverStatus === "needs-you") return "waiting";
  return i.running || i.serverStatus === "busy" ? "working" : "idle";
}

/** The chip's tooltip: the window, how many compactions, and summarising while one runs. */
export function contextTitle(ctx: Pick<ThreadContext, "tokens" | "window" | "compactions" | "compacting">): string {
  const n = ctx.compactions.count;
  const parts = [
    ctx.window ? `${formatTokens(ctx.tokens)} of ${formatTokens(ctx.window)} tokens` : `${formatTokens(ctx.tokens)} tokens`,
    `${n} ${n === 1 ? "compaction" : "compactions"}`,
  ];
  if (ctx.compacting) parts.push("summarising…");
  return parts.join(" · ");
}

export function contextView(ctx: Pick<ThreadContext, "tokens" | "window" | "startAt">): ContextView {
  const percent = ctx.window ? Math.round((ctx.tokens / ctx.window) * 100) : null;
  const tokens = `${formatTokens(ctx.tokens)} tokens`;
  return { label: percent === null ? tokens : `${tokens} · ${percent}%`, percent, warn: ctx.startAt !== undefined && ctx.tokens > ctx.startAt };
}
