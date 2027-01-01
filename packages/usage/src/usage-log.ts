/**
 * Usage events — one record per model call, from any source, in one
 * provider-agnostic shape. Engine calls append them to the wolf's den
 * (usage/<YYYY-MM>.jsonl); `wolfpack usage` also derives them from pi session
 * files and pi-durable stores, which already record per-reply usage.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { getProviders } from "@earendil-works/pi-ai/compat";
import { hasOwnCredentials } from "./own-credentials.js";
import type { PriceTable } from "./price-table.js";
import { priceLoggedEvent } from "./pricing.js";

/** Where the call was observed. */
export type UsageSource = "engine" | "pi" | "durable";

/**
 * How the call is paid for: `api` (metered key), `subscription` (a plug-in that brings its own
 * credentials: cost is notional), or the provider's id when the provider is unknown.
 */
export type UsageBilling = "api" | "subscription" | (string & {});

/** Where `costUsd` came from. */
export type CostSource = "reported" | "computed" | "notional" | "unknown";

/** What kind of work a call was for (docs/architecture/usage.md section 2). The only values `step` may take. */
export const STEPS = ["chat", "subagent", "observe", "consolidate", "distill", "curate", "graduation", "tidy", "other"] as const;
export type Step = (typeof STEPS)[number];

export const ENGINE_STEP_TO_STEP = {
  classify: "observe",
  consolidate: "consolidate",
  distill: "distill",
  workRecord: "consolidate",
  workDistill: "graduation",
  workLog: "consolidate",
  workCompact: "consolidate",
  workTidy: "tidy",
  produce: "curate",
  contradict: "curate",
  classifyToSection: "curate",
  matchSubject: "curate",
  confirmSubject: "curate",
  sectionSummary: "curate",
  labelSection: "curate",
  splitSection: "curate",
} as const satisfies Record<string, Step>;

export interface UsageEvent {
  /**
   * Stable id, set when the event enters the usage ledger (`pi:<session>:<entry>`,
   * `durable:<host>/<wolf>:<entry>:<index>`, `engine:<wolf>:<sha256 of the log line>`).
   */
  id?: string;
  /** ISO timestamp of the call. */
  ts: string;
  wolf: string;
  source: UsageSource;
  /** Session / conversation the call belongs to, when known. */
  session?: string;
  /** What made the call: `main`, `subagent`, or `step:<engine step>`. */
  use: string;
  /** Provider id as recorded (`anthropic`, `openrouter`, a plug-in's id, …). */
  provider: string;
  billing: UsageBilling;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** USD for the call: real spend for api, the API-equivalent for flat-rate plug-in calls. */
  costUsd?: number;
  costSource: CostSource;
  /** Stamped by the harness at the turn boundary; absent on older rows. */
  machine?: string;
  workspace?: string;
  item?: string;
  thread?: string;
  /** Kind of work; see STEPS. Absent on older rows. */
  step?: Step;
  /** Version of the price table the cost was computed with. */
  priceTable?: string;
}

const STAMP_FIELDS = ["machine", "workspace", "item", "thread", "priceTable"] as const;

/**
 * Rows stored before billingFor knew the provider carry its id as `billing`. Restate them on read (the file is not touched):
 * a metered built-in provider is `api`; a plug-in with its own credentials is notional, priced with `override`, else the shipped
 * prices and catalog, if the row has no cost. Any other provider (a flat-rate built-in, a plug-in not installed here) stays as stored.
 */
function restateBilling(e: UsageEvent, override?: PriceTable): UsageEvent {
  if (typeof e.provider !== "string" || e.billing !== e.provider) return e;
  const billing = billingFor(e.provider);
  if (billing !== "subscription") return { ...e, billing };
  const out = priceLoggedEvent({ ...e, billing }, override);
  return out.costSource === "unknown" ? out : { ...out, costSource: "notional" };
}

/**
 * Parse one stored usage row. Old rows pass through, their billing restated (restateBilling). A new field of
 * the wrong type, or a `step` outside STEPS, is dropped; the row is kept so
 * spend is never lost. `override` (the pack's usage.prices) prices a restated row.
 */
export function parseUsageEvent(raw: unknown, override?: PriceTable): UsageEvent | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out = { ...(raw as Record<string, unknown>) };
  for (const k of STAMP_FIELDS) {
    if (k in out && typeof out[k] !== "string") delete out[k];
  }
  if ("step" in out && !STEPS.includes(out.step as Step)) delete out.step;
  return restateBilling(out as unknown as UsageEvent, override);
}

// Built-in providers sold as a plan or sign-in, not per token. pi-ai has no property for this: its plans take an API key like
// any other, and most providers with a subscription sign-in also sell metered keys. `*-token-plan*` ids are matched by name.
const FLAT_RATE = new Set(["openai-codex", "github-copilot", "opencode-go", "kimi-coding", "zai", "zai-coding-cn"]);

/**
 * Billing for a provider id: own-credential plug-ins first, then pi-ai's metered providers. Flat-rate and unknown providers
 * bill as themselves.
 */
export function billingFor(provider: string): UsageBilling {
  if (hasOwnCredentials(provider)) return "subscription";
  const metered = !FLAT_RATE.has(provider) && !provider.includes("-token-plan") && (getProviders() as string[]).includes(provider);
  return metered ? "api" : provider;
}

/** The den's usage log for a timestamp: <den>/usage/<YYYY-MM>.jsonl. */
export function usageLogPath(den: string, ts: string = new Date().toISOString()): string {
  return path.join(den, "usage", `${ts.slice(0, 7)}.jsonl`);
}

/** Append one event. Never throws — usage logging must not fail a model call. */
export function appendUsageEvent(den: string, event: UsageEvent): void {
  try {
    const file = usageLogPath(den, event.ts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(event) + "\n");
  } catch {
    /* best effort */
  }
}

/** Read every event in a den's usage logs (skips unparsable lines). */
export function readUsageLog(den: string, override?: PriceTable): UsageEvent[] {
  const dir = path.join(den, "usage");
  let files: string[];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .sort();
  } catch {
    return [];
  }
  const out: UsageEvent[] = [];
  for (const f of files) {
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = parseUsageEvent(JSON.parse(line), override);
        if (e) out.push(e);
      } catch {
        /* skip a torn line */
      }
    }
  }
  return out;
}
