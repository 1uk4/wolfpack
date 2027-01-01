/**
 * wolfpack usage hub [wolf] [--since 7d|30d|24h|YYYY-MM-DD|all] [--by wolf|machine|workspace|step|item|model|day|project] [--json]
 *
 * The hub's daily summaries (every machine that posts them), read through the SDK (usage.stats). The default `wolfpack usage` is
 * the local ledger report and does not touch the hub.
 */
import { costCells } from "./cost-cells.js";
import { USAGE_GROUP_BYS } from "@wolfpack/protocol";
import { parseSince } from "@wolfpack/usage";
import type { V1Api } from "@wolfpack/client";
import { shortNumber } from "./usage.js";

export interface UsageHubOptions {
  since?: string;
  by?: string;
  json?: boolean;
}

/** UTC day (the hub's `since` is a UTC day, inclusive). */
const utcDay = (d: Date): string => d.toISOString().slice(0, 10);

export async function usageHubCmd(
  client: Pick<V1Api, "usage">,
  wolf: string | undefined,
  opts: UsageHubOptions,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<void> {
  const by = opts.by ?? "wolf";
  if (!(USAGE_GROUP_BYS as readonly string[]).includes(by)) throw new Error(`--by: with --hub expected one of ${USAGE_GROUP_BYS.join(", ")}, got "${by}"`);
  const sinceArg = opts.since ?? "7d";
  const since = parseSince(sinceArg);
  const stats = await client.usage.stats({
    query: { by: by as (typeof USAGE_GROUP_BYS)[number], ...(since ? { since: utcDay(since) } : {}), ...(wolf ? { wolf } : {}) },
  });
  if (opts.json) {
    write(JSON.stringify(stats, null, 2) + "\n");
    return;
  }
  const head = [by.toUpperCase(), "CALLS", "INPUT", "OUTPUT", "CACHE READ", "CACHE WRITE", "COST API", "PLUG-IN · EST.", "COST OTHER"];
  const cells = (key: string, m: typeof stats.total) => [
    key,
    String(m.calls),
    shortNumber(m.input),
    shortNumber(m.output),
    shortNumber(m.cacheRead),
    shortNumber(m.cacheWrite),
    ...costCells(m),
  ];
  const rows = [...stats.groups.map((g) => cells(g.title ?? g.key, g)), cells("total", stats.total)];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((x, i) => (i === 0 ? x.padEnd(widths[i]!) : x.padStart(widths[i]!))).join("  ");
  const window = since ? `since ${sinceArg}` : "all time";
  const lines = [`\n  Hub usage summaries — ${wolf ? `${wolf}, ` : ""}${window}, by ${by}\n`, ...[head, ...rows].map((r) => "  " + line(r))];
  if (stats.total.unpriced > 0) lines.push(`\n  ${stats.total.unpriced} call(s) unpriced`);
  lines.push("\n  Cost kinds are never summed: API = real price paid, plug-in · est. = estimated, local models are free.");
  write(lines.join("\n") + "\n");
}
