// The hub's model catalog for GET /v1/models. A short hand-kept list: static data, no I/O, so it can never stall the event loop.
// Add a model by adding a row. Exactly one row carries `default`, and it is a codingChat row.
// Reachability is computed per request from the presence reports (workerd's key presence, each wolfd's transport): no new report, no probe.
// OpenAI chat rows are deliberately absent: the engine cannot run OpenAI and the provider registry has no OpenAI key slot, so a row could never be reachable.
import { DEFAULT_PRICES } from "@wolfpack/usage";
import { PluginCatalogProviderSchema, type InventoryEntry, type ModelCatalog, type ModelCatalogQuery, type ModelRow } from "@wolfpack/protocol";
import { providerForSlot } from "@wolfpack/client/runtime";

const ONE_M = 1_000_000;
const chat = (r: Omit<ModelRow, "kind" | "codingChat">): ModelRow => ({ ...r, kind: "chat", codingChat: true });

const priced = (r: ModelRow): ModelRow => {
  const p = DEFAULT_PRICES.models[`${r.provider}/${r.id}`];
  return p ? { ...r, price: { input: p.input, output: p.output } } : r;
};

const RAW_MODELS: ModelRow[] = [
  chat({ provider: "anthropic", id: "claude-opus-5-6", hint: "Deepest reasoning", label: "Claude Opus 5.6", contextWindow: ONE_M }),
  chat({ provider: "anthropic", id: "claude-sonnet-5-6", hint: "Balanced, everyday coding", label: "Claude Sonnet 5.6", contextWindow: ONE_M }),
  chat({ provider: "anthropic", id: "claude-opus-5-5", hint: "Deepest reasoning", label: "Claude Opus 5.5", contextWindow: ONE_M }),
  chat({ provider: "anthropic", id: "claude-sonnet-5-5", hint: "Balanced, everyday coding", label: "Claude Sonnet 5.5", contextWindow: ONE_M, default: true }),
  chat({ provider: "anthropic", id: "claude-haiku-5-5", hint: "Fast", label: "Claude Haiku 5.5", contextWindow: ONE_M }),
  chat({ provider: "anthropic", id: "claude-fable-5-1", hint: "Most capable, long tasks", label: "Claude Fable 5.1", contextWindow: ONE_M }),
  chat({ provider: "anthropic", id: "claude-fable-5", label: "Claude Fable 5", contextWindow: ONE_M }),
  chat({ provider: "anthropic", id: "claude-opus-4-6", label: "Claude Opus 4.6", contextWindow: 200_000 }),
  chat({ provider: "anthropic", id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", contextWindow: 200_000 }),
  chat({ provider: "anthropic", id: "claude-haiku-4-5", label: "Claude Haiku 4.5", contextWindow: 200_000 }),
  // Dictation service: listed so the Keys and model views can name it, never a thread model.
  { provider: "deepgram", id: "nova-3", label: "Deepgram Nova 3", kind: "speech", codingChat: false },
];

/** Display names of the built-in API providers, as data: add a provider by adding a line. A provider without one is shown by its id. */
const BUILTIN_PROVIDER_LABELS: Record<string, string> = { anthropic: "Anthropic", deepgram: "Deepgram" };

export const BUILTIN_MODELS: ModelRow[] = RAW_MODELS.map(priced).map((r) => ({
  ...r,
  source: "builtin" as const,
  providerLabel: BUILTIN_PROVIDER_LABELS[r.provider] ?? r.provider,
}));

/** A machine as the presence snapshot lists it (the part this file reads). */
export interface CatalogMachine {
  id: string;
  machine: string | null;
  entries: InventoryEntry[];
  /** Link state and ms epoch of the last report. A machine whose link is offline keeps its last report in the snapshot; its keys are stale. */
  link?: "online" | "offline";
  at?: number;
}

/** Providers the engine can run as a chat model with a subscription transport (Claude only today). */
const SUBSCRIPTION_PROVIDERS = new Set(["anthropic"]);

function reachability(row: ModelRow, entries: InventoryEntry[], wolf: string | undefined): Pick<ModelRow, "reachable" | "reason"> {
  const slotPresent = entries.some((e) => e.kind === "workerd" && e.keys?.some((k) => k.present && providerForSlot(k.slot)?.id === row.provider));
  const wolves = entries.filter((e) => e.kind === "wolfd" && (wolf === undefined || e.id === wolf));
  const subscription = wolves.some((e) => e.transport === "subscription");
  if (row.kind === "chat" && row.provider !== "anthropic") return { reachable: false, reason: "not-supported" };
  if (slotPresent || (SUBSCRIPTION_PROVIDERS.has(row.provider) && row.kind === "chat" && subscription)) return { reachable: true };
  return { reachable: false, reason: "no-key" };
}

/** Which machines a query names. `machine`: a host id exactly, else a machine name only when exactly one host has it (an ambiguous name matches none). `wolf`: the hosts reporting that wolf; when several do, only the freshest report counts. Offline links are ignored (stale keys). */
function pickMachines(q: ModelCatalogQuery, machines: CatalogMachine[]): CatalogMachine[] {
  const live = machines.filter((m) => m.link !== "offline");
  if (q.wolf) {
    const hosts = live.filter((m) => m.entries.some((e) => e.kind === "wolfd" && e.id === q.wolf));
    return hosts.length === 0 ? [] : [hosts.reduce((a, b) => ((b.at ?? 0) > (a.at ?? 0) ? b : a))];
  }
  const byId = live.filter((m) => m.id === q.machine);
  if (byId.length > 0) return byId;
  const byName = live.filter((m) => m.machine === q.machine);
  return byName.length === 1 ? byName : [];
}

/** Plug-in provider rows a wolfd entry reports (`providers`), validated: an entry that does not parse is skipped, and a plug-in provider cannot take a built-in provider's id. Kind chat; reachable only where reported. */
function pluginRows(entries: InventoryEntry[], wolf: string | undefined): ModelRow[] {
  const taken = new Set(BUILTIN_MODELS.map((r) => r.provider));
  const out = new Map<string, ModelRow>();
  for (const e of entries) {
    if (e.kind !== "wolfd" || (wolf !== undefined && e.id !== wolf)) continue;
    for (const raw of e.providers ?? []) {
      const p = PluginCatalogProviderSchema.safeParse(raw);
      if (!p.success || taken.has(p.data.provider)) continue;
      for (const m of p.data.models) {
        const key = `${p.data.provider}/${m.id}`;
        if (out.has(key)) continue;
        out.set(key, {
          provider: p.data.provider,
          id: m.id,
          label: m.label,
          kind: "chat",
          codingChat: true,
          source: "plugin",
          providerLabel: p.data.label,
          ...(m.hint ? { hint: m.hint } : {}),
          ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
          ...(m.price ? { price: m.price } : {}),
        });
      }
    }
  }
  return [...out.values()];
}

/** The catalog the route serves. Plug-in provider rows come from the wolfd entries of the machines asked about; with no wolf or machine named, from every live (not offline) machine, and carry no `reachable`. With `q.wolf` or `q.machine`, each row also gets `reachable` for that machine; an unknown, offline or ambiguous machine gets reachable:false, reason "machine-unknown". */
export function modelCatalog(q: ModelCatalogQuery = {}, machines: CatalogMachine[] = []): ModelCatalog {
  if (!q.wolf && !q.machine) {
    const live = machines.filter((m) => m.link !== "offline").flatMap((m) => m.entries);
    return { models: [...BUILTIN_MODELS, ...pluginRows(live, undefined)], source: "builtin" };
  }
  const found = pickMachines(q, machines);
  if (found.length === 0) return { models: BUILTIN_MODELS.map((r) => ({ ...r, reachable: false, reason: "machine-unknown" as const })), source: "builtin" };
  const entries = found.flatMap((m) => m.entries);
  const plugin = pluginRows(entries, q.wolf).map((r) => ({ ...r, reachable: true }));
  return { models: [...BUILTIN_MODELS.map((r) => ({ ...r, ...reachability(r, entries, q.wolf) })), ...plugin], source: "builtin" };
}

/**
 * Who may ask for machine-scoped reachability (it reveals key presence and transport): the owner and a device token (owner-equivalent, as for needs-you; the console's browser calls it) are checked by the caller.
 * A wolf or machine caller (`hostId` = its host) may ask only about its own host: every host the query resolves to (same matching as the answer) must be its own,
 * and a query that resolves to none must literally name its own host (or, for `wolf`, a wolf it owns). `ownWolf` is the caller's wolf name for a wolf token.
 */
export function modelQueryAllowed(
  q: ModelCatalogQuery,
  machines: CatalogMachine[],
  caller: { hostId: string | undefined; wolf?: string; placed: (wolf: string) => boolean },
): boolean {
  if (!q.wolf && !q.machine) return true;
  if (caller.hostId === undefined) return false;
  if (q.wolf && (caller.wolf !== undefined ? q.wolf !== caller.wolf : !caller.placed(q.wolf))) return false;
  const found = pickMachines(q, machines);
  if (found.some((m) => m.id !== caller.hostId)) return false;
  return found.length > 0 || q.machine === undefined || q.machine === caller.hostId || q.wolf !== undefined;
}
