/**
 * Price table as data: USD per million tokens, keyed `provider/model` or bare `model`.
 * The shipped default lives in prices/default.ts; a pack may override entries.
 */
import { createHash } from "node:crypto";

export interface PriceRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface PriceTable {
  version: string;
  models: Record<string, PriceRates>;
}

const RATE_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

function asObject(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`price table: ${what} must be an object`);
  return v as Record<string, unknown>;
}

/** Strict parse: unknown keys, a missing rate or a negative/non-finite number throw. */
export function parsePriceTable(raw: unknown): PriceTable {
  const t = asObject(raw, "table");
  for (const k of Object.keys(t)) if (k !== "version" && k !== "models") throw new Error(`price table: unknown key "${k}"`);
  if (typeof t.version !== "string" || !t.version) throw new Error("price table: version must be a non-empty string");
  const models: Record<string, PriceRates> = {};
  for (const [name, r] of Object.entries(asObject(t.models, "models"))) {
    const rates = asObject(r, `models["${name}"]`);
    for (const k of Object.keys(rates)) {
      if (!(RATE_KEYS as readonly string[]).includes(k)) throw new Error(`price table: unknown rate "${k}" for ${name}`);
    }
    const out = {} as PriceRates;
    for (const k of RATE_KEYS) {
      const v = rates[k];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`price table: ${name}.${k} must be a number >= 0`);
      out[k] = v;
    }
    models[name] = out;
  }
  return { version: t.version, models };
}

/**
 * The owner's override from pack-level settings. `source` is the plain `usage.prices` value or a
 * getter for it; undefined/null → no override. Throws on an invalid table.
 */
export function loadPriceOverride(source?: unknown): PriceTable | undefined {
  const raw = typeof source === "function" ? (source as () => unknown)() : source;
  return raw === undefined || raw === null ? undefined : parsePriceTable(raw);
}

/** Short stable id of an override's content, for the priceTable stamp. */
export function overrideHash(o: PriceTable): string {
  const sorted = Object.keys(o.models)
    .sort()
    .map((k) => [k, o.models[k]]);
  return createHash("sha256")
    .update(JSON.stringify([o.version, sorted]))
    .digest("hex")
    .slice(0, 6);
}
