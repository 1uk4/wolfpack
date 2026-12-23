/**
 * Usage events — one record per model call, from any source, in one
 * provider-agnostic shape. Engine calls append them to the wolf's den
 * (usage/<YYYY-MM>.jsonl); `wolfpack usage` also derives them from pi session
 * files and pi-durable stores, which already record per-reply usage.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** Where the call was observed. */
export type UsageSource = "engine" | "pi" | "durable";

/**
 * How the call is paid for: `api` (metered key), `subscription` (Max plan —
 * cost is notional), or the provider's id for anything else (e.g. `openrouter`).
 */
export type UsageBilling = "api" | "subscription" | (string & {});

/** Where `costUsd` came from. */
export type CostSource = "reported" | "computed" | "notional" | "unknown";

/** What kind of work a call was for (docs/architecture/usage.md section 2). The only values `step` may take. */
export const STEPS = ["chat", "subagent", "observe", "consolidate", "distill", "curate", "graduation", "tidy", "other"] as const;
export type Step = (typeof STEPS)[number];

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
  /** Provider id as recorded (`anthropic`, `claude-stateless`, `claude-agent-sdk`, `openrouter`, …). */
  provider: string;
  billing: UsageBilling;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** USD for the call: real spend for api, the API-equivalent for subscription. */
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
 * Parse one stored usage row. Old rows pass through unchanged. A new field of
 * the wrong type, or a `step` outside STEPS, is dropped; the row is kept so
 * spend is never lost.
 */
export function parseUsageEvent(raw: unknown): UsageEvent | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out = { ...(raw as Record<string, unknown>) };
  for (const k of STAMP_FIELDS) {
    if (k in out && typeof out[k] !== "string") delete out[k];
  }
  if ("step" in out && !STEPS.includes(out.step as Step)) delete out.step;
  return out as unknown as UsageEvent;
}

/** Billing for a provider id. Unknown providers bill as themselves. */
export function billingFor(provider: string): UsageBilling {
  switch (provider) {
    case "anthropic":
      return "api";
    case "claude-bridge": // retired provider id, still in old usage logs
    case "claude-stateless":
    case "claude-agent-sdk":
      return "subscription";
    default:
      return provider;
  }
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
export function readUsageLog(den: string): UsageEvent[] {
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
        const e = parseUsageEvent(JSON.parse(line));
        if (e) out.push(e);
      } catch {
        /* skip a torn line */
      }
    }
  }
  return out;
}
