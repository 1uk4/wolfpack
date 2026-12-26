/** Text and small formatters of the sub-agent manager: what a child's step, a card question, an idle resume and a cwd move read like. */
import type { Card } from "@wolfpack/protocol";
import type { Workspace } from "@wolfpack/workspaces";

export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Compact token count: 850, 3.2k, 45k. */
export function formatTokens(n: number): string {
  return n < 1000 ? String(n) : n < 10000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`;
}

/** A branch-safe slug: lowercase letters, digits, "." "_" "-"; never empty. */
export function slugify(text: string, max = 40): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return s || "x";
}

/** Pinned by the mid-turn cwd test: tools called later in the same turn already run in the new cwd; the prompt names it from the next turn. */
export const CWD_MOVE_NOTE = "Tools you call later in this turn already run there; your system prompt names it from your next turn.";

/** The line put before a brief when an existing thread moved into its new feature worktree. */
export const cwdMoveNote = (ws: Workspace): string => `This thread now works in ${ws.path} on ${ws.branch}; use paths there. ${CWD_MOVE_NOTE}\n\n`;

export const WORKTREE_HINT = 'Use isolation: "worktree" for a writer that should not share the checkout.';

export const WORK_ID = /\bwork-[a-z0-9]+-[A-Za-z0-9]+\b/;

/** One line of "what it is doing": the tool and the first thing it was given. */
export function stepOf(name: string, args: unknown): string {
  const a = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  const hint = [a.path, a.file_path, a.command, a.pattern, a.query].find((v) => typeof v === "string") as string | undefined;
  const text = hint ? `${name} ${hint.replace(/\s+/g, " ").trim()}` : name;
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** A pending card as readable text for the parent: page titles, then each question with its context, choices and trade-offs. */
export function cardQuestionText(card: Card): string {
  const pages = card.steps ?? [{ title: card.title, fields: card.fields.map((f) => f.id) }];
  const out: string[] = [];
  for (const [i, page] of pages.entries()) {
    if (page.title) out.push(pages.length > 1 ? `Page ${i + 1} of ${pages.length}: ${page.title}` : page.title);
    for (const id of page.fields) {
      const f = card.fields.find((x) => x.id === id);
      if (!f) continue;
      out.push(`- ${f.label} (${f.kind}, ${f.optional ? "optional" : "required"})`);
      if (f.description) out.push(`  Context: ${f.description}`);
      const options = (f as { options?: { label: string; tradeoff?: string }[] }).options ?? [];
      for (const o of options) out.push(`  * ${o.label}${o.tradeoff ? ` — ${o.tradeoff}` : ""}`);
    }
  }
  return out.join("\n");
}

export type SilenceCause = "idle" | "stall";
export const CAUSE_TEXT: Record<SilenceCause, string> = { idle: "the 90 s idle timeout", stall: "the stall watchdog" };

/** Sent to a child whose turn was cut off after a silent stretch (bridge idle kill or stall watchdog). The killed turn may have done part of its work, so it must look first. */
export const IDLE_RESUME_TEXT =
  "Your previous turn was cut off after a silent stretch (no output). Check the current state (git status, git log, the files) before repeating any step, and do not repeat a commit, push or merge that already happened. Then continue where you left off.";
