/**
 * Cost for a usage event. One resolver picks the rates, in this order: the source's own
 * reported cost, the owner's override, the shipped default table, pi-ai's catalog; a model
 * none of them knows is left unpriced (costSource unknown, no costUsd), never zero.
 * Subscription calls price as their API-equivalent ("notional"), the rest as "computed".
 */
import { calculateCost, type Usage } from "@earendil-works/pi-ai";
import { getModels, getProviders } from "@earendil-works/pi-ai/compat";
import { overrideHash, type PriceRates, type PriceTable } from "./price-table.js";
import { DEFAULT_PRICES } from "./prices/default.js";
import type { UsageEvent } from "./usage-log.js";

type CatalogModel = Parameters<typeof calculateCost>[0];

const catalogs = new Map<string, Map<string, CatalogModel>>();

/** The catalog model for a provider + model id, if pi-ai knows it. */
export function catalogModel(provider: string, model: string): CatalogModel | undefined {
  let byId = catalogs.get(provider);
  if (!byId) {
    byId = new Map();
    try {
      for (const m of getModels(provider as Parameters<typeof getModels>[0])) byId.set(m.id, m);
    } catch {
      /* not a catalog provider */
    }
    catalogs.set(provider, byId);
  }
  return byId.get(model) ?? byId.get(model.slice(model.lastIndexOf("/") + 1));
}

/** A model id's metered listings: how many providers have it, and the rates if they all agree (else null). */
let byModelId: Map<string, { model: CatalogModel | null; providers: number }> | undefined;

/** The catalog model for an id whose provider is unknown: only when two or more providers list it, all at the same rates. */
function unambiguousModel(model: string): CatalogModel | undefined {
  if (!byModelId) {
    byModelId = new Map();
    for (const provider of getProviders())
      for (const m of getModels(provider)) {
        if (!m.cost.input && !m.cost.output) continue; // a plan's zero rates say nothing about the API price
        const seen = byModelId.get(m.id);
        if (!seen) byModelId.set(m.id, { model: m, providers: 1 });
        else {
          seen.providers++;
          if (seen.model && JSON.stringify(seen.model.cost) !== JSON.stringify(m.cost)) seen.model = null;
        }
      }
  }
  const hit = byModelId.get(model);
  return hit && hit.providers > 1 ? (hit.model ?? undefined) : undefined;
}

/** An event before pricing. */
export type UnpricedEvent = Omit<UsageEvent, "costUsd" | "costSource">;

type Via = "override" | "default" | "catalog";

function lookup(table: PriceTable, provider: string, model: string): PriceRates | undefined {
  const bare = model.slice(model.lastIndexOf("/") + 1);
  return table.models[`${provider}/${model}`] ?? table.models[model] ?? table.models[`${provider}/${bare}`] ?? table.models[bare];
}

/** The one resolver: rates (as a catalog-shaped model) and where they came from. */
export function resolvePrice(provider: string, model: string, override?: PriceTable): { model: CatalogModel; via: Via } | undefined {
  const wrap = (rates: PriceRates): CatalogModel => ({ cost: rates }) as unknown as CatalogModel;
  const o = override && lookup(override, provider, model);
  if (o) return { model: wrap(o), via: "override" };
  const d = lookup(DEFAULT_PRICES, provider, model);
  if (d) return { model: wrap(d), via: "default" };
  const c = catalogModel(provider, model);
  return c ? { model: c, via: "catalog" } : undefined;
}

function stampFor(via: Via, override?: PriceTable): string {
  if (via === "override" && override) return `${DEFAULT_PRICES.version}+override:${overrideHash(override)}`;
  return via === "catalog" ? `${DEFAULT_PRICES.version}+catalog` : DEFAULT_PRICES.version;
}

/**
 * Price one call. `reported` is the source's own cost total (used when > 0);
 * `cacheWrite1h` is Anthropic's 1h-retention share of cacheWrite, when known.
 */
export function priceEvent(e: UnpricedEvent, reported?: number, cacheWrite1h?: number, override?: PriceTable): UsageEvent {
  const subscription = e.billing === "subscription";
  if (reported !== undefined && reported > 0) return { ...e, costUsd: reported, costSource: subscription ? "notional" : "reported" };
  // A plug-in's model is priced as Anthropic's, else by an id the whole catalog agrees on.
  let hit = resolvePrice(subscription ? "anthropic" : e.provider, e.model, override);
  const byId = !hit && subscription ? unambiguousModel(e.model) : undefined;
  if (byId) hit = { model: byId, via: "catalog" };
  if (!hit) return { ...e, costSource: "unknown" };
  const usage: Usage = {
    input: e.input,
    output: e.output,
    cacheRead: e.cacheRead,
    cacheWrite: e.cacheWrite,
    cacheWrite1h,
    totalTokens: e.input + e.output + e.cacheRead + e.cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const cost = calculateCost(hit.model, usage);
  return { ...e, costUsd: cost.total, costSource: subscription ? "notional" : "computed", priceTable: stampFor(hit.via, override) };
}

/** Fill in a cost an engine event arrived without; keep one it already has. */
export function priceLoggedEvent(e: UsageEvent, override?: PriceTable): UsageEvent {
  if (e.costUsd !== undefined && e.costSource !== "unknown") return e;
  const { costUsd, costSource: _, ...rest } = e;
  return priceEvent(rest, costUsd, undefined, override);
}
