import type { CostSums, ThreadContext, ThreadCost, ThreadCostSplit } from "@wolfpack/protocol";
import { costParts, usd, type CostMeasures } from "../../../shared/cost";
import { formatTokens } from "../../../shared/ui/format-tokens";

export interface Figure {
  text: string;
  est: boolean;
  /** Further billing kinds not named in `text`: they are never summed, the details list each. */
  more?: number;
}

const NONE: Figure = { text: "—", est: false };
const NOT_COUNTED: Figure = { text: "not counted", est: false };

/** One total when a single billing kind has a value; two or more are listed, never summed. */
function money(m: CostMeasures & { unpriced: number }): Figure {
  const other = m.otherUsd ?? 0;
  const kinds = [m.apiUsd, m.notionalUsd, other].filter((v) => v > 0);
  if (kinds.length > 1) {
    return { text: costParts(m)[0]!.split(" · ")[0]!, est: m.apiUsd === 0 && m.notionalUsd > 0, more: kinds.length - 1 };
  }
  if (kinds.length === 1) return { text: usd(kinds[0]!), est: m.notionalUsd > 0 };
  if (m.unpriced > 0) return NOT_COUNTED;
  return m.calls > 0 ? { text: "local · free", est: false } : NONE;
}

function plain(c: ThreadCost): Figure {
  if (c.calls === 0) return NONE;
  if (c.usd === null) return NOT_COUNTED;
  const tagged = c.apiUsd !== undefined || c.notionalUsd !== undefined || c.otherUsd !== undefined;
  if (tagged && (c.apiUsd || c.notionalUsd || c.otherUsd)) {
    return money({ apiUsd: c.apiUsd ?? 0, notionalUsd: c.notionalUsd ?? 0, otherUsd: c.otherUsd ?? 0, calls: c.calls, unpriced: 0 });
  }
  return c.usd > 0 ? { text: usd(c.usd), est: false } : NOT_COUNTED;
}

export function costFigure(split: ThreadCostSplit | null, cost: ThreadCost | null): Figure {
  if (split) return money(split.total);
  return cost ? plain(cost) : NONE;
}

export function todayFigure(split: ThreadCostSplit): Figure {
  const day: CostSums | undefined = split.byDay.find((d) => d.day === split.today)?.sums;
  return day ? money(day) : NONE;
}

export interface Ring {
  percent: number | null;
  mark: number | null;
  amber: boolean;
  label: string;
}

export function ringOf(c: ThreadContext | null): Ring | null {
  if (!c) return null;
  const share = (n: number): number | null => (c.window ? Math.min(Math.round((n / c.window) * 100), 100) : null);
  return {
    percent: share(c.tokens),
    mark: c.startAt === undefined ? null : share(c.startAt),
    amber: c.startAt !== undefined && c.tokens > c.startAt,
    label: c.window ? `${formatTokens(c.tokens)} / ${formatTokens(c.window)}` : `${formatTokens(c.tokens)} tokens`,
  };
}
