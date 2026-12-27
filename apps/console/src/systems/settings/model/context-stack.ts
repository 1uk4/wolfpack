// Pure logic for the Turn assembly context stack: the blocks of one prompt grouped in four bands, with sizes and shares.
import type { PromptView } from "@wolfpack/protocol";
import { estimateTokens } from "../../../shared/ui/prompt-text";

export type BandId = "system" | "request" | "tools" | "conversation";
export interface StackRow {
  id: string;
  label: string;
  band: BandId;
  /** ≈ tokens; null when the size is not known (no catalog text, or the conversation). */
  tokens: number | null;
  /** Fraction of the known total; null when the size is unknown. */
  share: number | null;
  tag: "live" | "cached";
  /** Where the text comes from, in words. */
  source: string;
  /** Plain words shown instead of a size when there is none; null when a size shows or sizes are still loading. */
  sizeNote: string | null;
  /** The prompt has text in the catalog, so the row can open the reader. */
  openable: boolean;
}
export interface StackBand {
  id: BandId;
  title: string;
  note: string;
  rows: StackRow[];
}
export interface Stack {
  bands: StackBand[];
  total: number | null;
}

const BANDS: readonly { id: BandId; title: string; note: string }[] = [
  { id: "system", title: "System prompt", note: "Built at start-up, cached" },
  { id: "request", title: "Per-request sections", note: "Rebuilt for every request" },
  { id: "tools", title: "Tools", note: "Tool schemas sent with the prompt" },
  { id: "conversation", title: "Conversation", note: "The thread so far" },
];

/** The wording for where a prompt's text lives. */
export function sourceWord(p: Pick<PromptView, "id" | "source" | "file" | "scope"> | undefined): string {
  if (!p) return "built in";
  if (p.id.startsWith("plugin.") || p.file?.includes("/extensions/")) return "plugin";
  if (p.source === "override") return "wolf file";
  return "built in";
}

const WORKSPACE_FILES = new Set(["system.agents-md", "system.claude-md", "system.workspace-instructions"]);

/** Token count in short words: 850, 7.5k, 200k, 1M. */
export function tokenCount(n: number): string {
  const short = (v: number, unit: string) => `${v.toFixed(v >= 10 ? 0 : 1).replace(/\.0$/, "")}${unit}`;
  if (n >= 1_000_000) return short(n / 1_000_000, "M");
  return n >= 1000 ? short(n / 1000, "k") : String(n);
}

/** Group the map's blocks and the catalog's tool schemas into bands. `prompts` null means the catalog has not loaded: sizes stay pending. */
export function buildStack(steps: readonly { id: string; label: string }[], prompts: readonly PromptView[] | null): Stack {
  const byId = new Map((prompts ?? []).map((p) => [p.id, p]));
  const mk = (id: string, label: string, band: BandId, tag: StackRow["tag"]): StackRow => {
    const p = byId.get(id);
    const tokens = p ? estimateTokens(p.text) : null;
    const source = WORKSPACE_FILES.has(id) && sourceWord(p) === "built in" ? "workspace file" : sourceWord(p);
    return {
      id,
      label,
      band,
      tokens,
      share: null,
      tag,
      source,
      sizeNote: prompts && tokens === null ? "size varies" : null,
      openable: !!p && p.text.length > 0,
    };
  };
  const rows: Record<BandId, StackRow[]> = {
    system: steps.filter((s) => s.id.startsWith("system.")).map((s) => mk(s.id, s.label, "system", "cached")),
    request: steps.filter((s) => s.id.startsWith("request.")).map((s) => mk(s.id, s.label, "request", "live")),
    tools: (prompts ?? []).filter((p) => p.kind === "tool").map((p) => mk(p.id, p.label, "tools", "cached")),
    conversation: [
      {
        id: "thread",
        label: "Thread history",
        band: "conversation",
        tokens: null,
        share: null,
        tag: "live",
        source: "thread",
        sizeNote: "grows each turn",
        openable: false,
      },
    ],
  };
  const all = Object.values(rows).flat();
  const total = prompts ? all.reduce((n, r) => n + (r.tokens ?? 0), 0) : null;
  if (total) for (const r of all) r.share = r.tokens === null ? null : r.tokens / total;
  return { bands: BANDS.map((b) => ({ ...b, rows: rows[b.id] })), total };
}

/** The model's context window in tokens, or null when the catalog does not say. */
export function windowFor(models: readonly { id: string; contextWindow?: number }[] | undefined, modelId: string | undefined): number | null {
  return models?.find((m) => m.id === modelId)?.contextWindow ?? null;
}
