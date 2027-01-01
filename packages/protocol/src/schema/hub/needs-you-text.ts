import type { Card } from "../cards/card.js";
import type { NeedsYouItem } from "./needs-you.js";

const BODY_MAX = 100;

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const cut = (s: string): string => {
  if (s.length <= BODY_MAX) return s;
  const head = s.slice(0, BODY_MAX - 1).replace(/[\uD800-\uDBFF]$/, "");
  return `${head.trimEnd()}\u2026`;
};

/** The card a wolf raises when a sub-agent's branch will not merge: known by its own abandon option, not by the question's words. */
const isMergeConflict = (card: Card): boolean => {
  const f = card.fields[0];
  return f?.kind === "single" && f.options.some((o) => o.value === "abandon" && o.label === "Abandon branch");
};

function cardBody(card: Card, headline: string): string {
  const f = card.fields[0];
  const label = oneLine(f?.label ?? "") || headline;
  if (isMergeConflict(card)) return "Conflict: sub-agent branch needs a decision";
  if (card.tool === "ask") {
    const steps = card.steps?.length ?? 1;
    return steps > 1 ? `Question (1 of ${steps}): ${label}` : `Question: ${label}`;
  }
  const meta = card.meta ?? {};
  if (card.tool === "thread_open" && typeof meta.title === "string" && meta.title) return `Confirm: hand off "${oneLine(meta.title)}" to its own thread`;
  if (meta.row === "message" && typeof meta.to === "string") return `Confirm: send a message to ${meta.to}`;
  return f?.kind === "confirm" ? `Confirm: ${label}` : `Question: ${label}`;
}

function body(item: NeedsYouItem): string {
  const headline = oneLine(item.headline);
  const name = oneLine(item.title ?? item.workId ?? "");
  const title = oneLine(item.title ?? "");
  switch (item.kind) {
    case "card":
      return item.card ? cardBody(item.card, headline) : `Question: ${headline}`;
    case "approval":
      if (item.approvalKind === "tool_call" || item.approvalKind === "message" || !name) return `Approve: ${headline.replace(/^Allow /, "")}`;
      return `Approve: ${item.approvalKind ?? "request"} ${title ? `"${title}"` : "a work item"}`;
    case "conflict":
      return `Conflict: ${!title && item.workId ? "a work item" : `"${title || headline}"`} needs a decision`;
    case "loop": {
      const prefix = `${name}: `;
      return `Loop: ${name && headline.startsWith(prefix) ? headline.slice(prefix.length) : headline}`;
    }
  }
}

export function needsYouText(item: NeedsYouItem): { title: string; body: string } {
  const thread = item.hostThreadId ? item.hostTitle : item.threadTitle;
  const title = [item.wolf, thread].filter(Boolean).join(" \u00b7 ");
  return { title: title || "Wolfpack", body: cut(body(item)) };
}
