/**
 * The model badge and picker's rules, kept apart from the view: which catalog rows the picker lists, which are greyed out and why, which provider
 * tabs are dimmed, and what the badge shows. Pure functions over the hub catalog (GET /v1/models?wolf=) and the thread's model (GET /v1/threads/:id/model).
 */
import type { ModelRow, ThreadModel } from "@wolfpack/protocol";

export interface PickerModel {
  provider: string;
  id: string;
  label: string;
  hint?: string;
  /** "$3 / $15": USD per million tokens in / out, when the hub knows the rate. */
  price?: string;
  /** A row that cannot run on this wolf's machine: shown, not selectable. */
  disabled: boolean;
  /** Short reason a disabled row cannot be picked. */
  why?: string;
}
export interface PickerProvider {
  provider: string;
  label: string;
  models: PickerModel[];
  /** Every model of the provider is unreachable: its tab is dimmed. */
  dim: boolean;
}

/** Fallback name for a row the hub sent without `providerLabel` (older hub), and the prefix compactLabel drops. */
const PROVIDER_LABELS: Record<string, string> = { anthropic: "Claude", openai: "OpenAI" };
export const providerLabel = (p: string): string => PROVIDER_LABELS[p] ?? p.charAt(0).toUpperCase() + p.slice(1);

const REASONS = { "no-key": "Add a key", "not-supported": "Not available yet", "machine-unknown": "Machine unknown" } as const;

export interface PickerOptions {
  /** List rows that are not coding-chat too (settings pickers hold any model a wolf can run). */
  includeAll?: boolean;
  /** Only these providers get a tab. */
  providers?: readonly string[];
  /** The current pick: listed (and so ticked) even when the catalog lacks it. */
  current?: { provider: string; id: string } | null;
}

/** Provider tabs in catalog order. Coding-chat rows unless `includeAll`; a row with `reachable` absent (older hub) counts as selectable. */
export function pickerProviders(rows: readonly ModelRow[], opts: PickerOptions = {}): PickerProvider[] {
  const out: PickerProvider[] = [];
  const cur = opts.current;
  const all: readonly Pick<ModelRow, "provider" | "id" | "label" | "hint" | "price" | "reachable" | "reason" | "codingChat" | "kind" | "providerLabel">[] =
    cur && cur.provider && !rows.some((r) => r.provider === cur.provider && r.id === cur.id)
      ? [...rows, { provider: cur.provider, id: cur.id, label: cur.id, codingChat: true, kind: "chat" as const }]
      : rows;
  for (const r of all) {
    if (opts.includeAll ? (r.kind ?? "chat") !== "chat" : !r.codingChat) continue;
    if (opts.providers && !opts.providers.includes(r.provider)) continue;
    let group = out.find((g) => g.provider === r.provider);
    if (!group) out.push((group = { provider: r.provider, label: r.providerLabel ?? providerLabel(r.provider), models: [], dim: false }));
    const disabled = r.reachable === false;
    group.models.push({
      provider: r.provider,
      id: r.id,
      label: r.label,
      ...(r.hint ? { hint: r.hint } : {}),
      ...(r.price ? { price: `$${r.price.input} / $${r.price.output}` } : {}),
      disabled,
      ...(disabled ? { why: r.reason ? REASONS[r.reason] : "Not available" } : {}),
    });
  }
  for (const g of out) g.dim = g.models.every((m) => m.disabled);
  return out;
}

export interface Badge {
  provider: string | null;
  label: string;
  /** The stored pick could not run, so the tier's model runs instead. */
  warn: boolean;
}

/** Badge: the model the thread's turns run on (`effective`), else the stored pick, else the wolf default from the catalog. */
export function badgeOf(thread: ThreadModel | undefined, rows: readonly ModelRow[] | undefined, tier?: string): Badge {
  const name = (ref: { provider: string; id: string }) => rows?.find((r) => r.provider === ref.provider && r.id === ref.id)?.label ?? ref.id;
  const warn = thread?.fallback === true;
  if (thread?.effective) return { provider: thread.effective.provider, label: name(thread.effective), warn };
  if (thread?.model) return { provider: thread.model.provider, label: name(thread.model), warn };
  // Nothing says which model runs: never guess from the catalog's default row (the wolf may run another); name the tier, or stay neutral.
  return { provider: null, label: tier ? (TIER_LABELS[tier] ?? "Model") : "Model", warn };
}

const TIER_LABELS: Record<string, string> = { main: "Main model", smart: "Smart model", fast: "Fast model" };

/** The phone's compact badge name: the provider word dropped ("Claude Sonnet 5.5" -> "Sonnet 5.5"). */
export const compactLabel = (label: string, provider: string | null): string => {
  if (!provider) return label;
  const word = providerLabel(provider);
  return label.startsWith(`${word} `) ? label.slice(word.length + 1) : label;
};

/** The badge is shown only on a live home or feature thread: not on a closed/graduated one (read-only history), nor a sub-agent or process thread. */
export const badgeVisible = (t: { kind?: string; closed?: boolean; parentThreadId?: string } | undefined): boolean =>
  t === undefined || ((t.kind === undefined || t.kind === "home" || t.kind === "feature") && !t.closed && !t.parentThreadId);

/**
 * The model a thread follows when it has no pick of its own: what the wolf says it runs (`effective`, only while there is no pick), else the model of
 * the thread's tier in the wolf's settings. Null when neither says, or the tier is unknown, or the wolf is too old to name the provider.
 */
export function wolfDefault(
  thread: ThreadModel | undefined,
  settings: { tierModels: Record<string, string>; tierProviders?: Record<string, string> | undefined } | undefined,
  tier: string | undefined,
): { provider: string; id: string } | null {
  if (thread && !thread.model && thread.effective) return thread.effective;
  const id = tier ? settings?.tierModels[tier] : undefined;
  const provider = tier ? settings?.tierProviders?.[tier] : undefined;
  return id && provider ? { provider, id } : null;
}

/** The picker's current pick for a tier: the tier's own provider when the catalog lists that provider with this id (the same id can be listed under two providers), else the first catalog row with that id, else `fallback`. */
export function tierPick(
  rows: readonly { provider: string; id: string }[],
  id: string,
  tierProvider?: string,
  fallback = "",
): { provider: string; id: string } {
  const row = (tierProvider && rows.find((r) => r.provider === tierProvider && r.id === id)) || rows.find((r) => r.id === id);
  return { provider: row?.provider ?? fallback, id };
}

/** The label of a tier's model: the row tierPick lands on, else the id. */
export function tierLabel(rows: readonly { provider: string; id: string; label: string }[], id: string, tierProvider?: string): string {
  const p = tierPick(rows, id, tierProvider);
  return rows.find((m) => m.id === id && m.provider === p.provider)?.label ?? id;
}
