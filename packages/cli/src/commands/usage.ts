/**
 * wolfpack usage [wolf] [--since 7d|30d|24h|YYYY-MM-DD|all] [--by wolf|model|billing|source|use|day|thread] [--thread <id>] [--json]
 * wolfpack usage context [--since 7d] [--json]
 * wolfpack usage hub [wolf] ...   (usage-hub.ts)
 *
 * Totals model calls, tokens and cost for every wolf, from the usage ledger (WOLFPACK_USAGE_DIR, else ~/.wolfpack/usage).
 * The report only reads the ledger: wolfd is the one process that ingests into it (F10-5), so deleted sessions never shrink
 * history. Grouping lives in @wolfpack/usage; this file only prints.
 *
 * --by use splits main / subagent[:<agent>] / step:<step>. The ledger keeps old
 * events as ingested (plain "subagent"); only new ingests carry the agent name.
 * `usage context` reads live session files (not the ledger): per tool, how
 * much result text landed in the main agent's context, vs subagent sessions.
 */
import { costCells } from "./cost-cells.js";
import path from "node:path";
import { loadConfig, localWolfDir, LOCAL_HOST } from "../core/config.js";
import { c } from "../core/render.js";
import {
  aggregate,
  collectContext,
  defaultLedgerDir,
  GROUP_BYS,
  isGroupBy,
  parseSince,
  priceOverrideFromEnv,
  readLedger,
  convThreadsFile,
  createConvThreadMap,
  resolveThreads,
  type ContextGroup,
  type UsageReport,
  type UsageRow,
} from "@wolfpack/usage";

export interface UsageOptions {
  since?: string;
  by?: string;
  /** Only rows of this thread id. */
  thread?: string;
  json?: boolean;
  /** The den of a local wolf (tests); default <wolvesRoot>/local/<wolf>/den. */
  denOf?: (wolf: string) => string;
  /** Ledger location (tests). */
  ledgerDir?: string;
}

/** 1234 → 1.2k, 1_234_567 → 1.2M. */
export function shortNumber(v: number): string {
  const abs = Math.abs(v);
  const fmt = (x: number, unit: string) => `${x >= 100 ? Math.round(x) : x.toFixed(1).replace(/\.0$/, "")}${unit}`;
  if (abs >= 1e9) return fmt(v / 1e9, "B");
  if (abs >= 1e6) return fmt(v / 1e6, "M");
  if (abs >= 1e3) return fmt(v / 1e3, "k");
  return String(v);
}

const HEADERS = ["", "CALLS", "INPUT", "OUTPUT", "CACHE READ", "CACHE WRITE", "TOTAL", "COST API", "PLUG-IN · EST.", "COST OTHER"];

function cells(r: UsageRow): string[] {
  return [
    r.key,
    String(r.calls),
    shortNumber(r.input),
    shortNumber(r.output),
    shortNumber(r.cacheRead),
    shortNumber(r.cacheWrite),
    shortNumber(r.totalTokens),
    ...costCells(r),
  ];
}

/** The report as a table: key column left-aligned, numbers right-aligned. */
function formatReport(report: UsageReport): string {
  const headers = [report.by.toUpperCase(), ...HEADERS.slice(1)];
  const body = report.rows.map(cells);
  const total = cells(report.total);
  const widths = headers.map((h, i) => Math.max(h.length, total[i]!.length, ...body.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((s, i) => (i === 0 ? s.padEnd(widths[i]!) : s.padStart(widths[i]!))).join("  ");
  const rule = c.dim(widths.map((w) => "─".repeat(w)).join("  "));
  return [c.bold(line(headers)), ...body.map(line), rule, c.bold(line(total))].join("\n");
}

function formatContextGroup(title: string, g: ContextGroup, top = 15): string {
  const head = `${title}: ${g.sessions} session file(s), ${g.toolCalls} tool calls (${g.spawns} subagent spawns), ${shortNumber(g.resultChars)} chars of tool output`;
  if (g.tools.length === 0) return c.bold(head);
  const rows = g.tools.slice(0, top).map((t) => [t.tool, String(t.calls), `${t.callShare.toFixed(1)}%`, shortNumber(t.chars), `${t.charShare.toFixed(1)}%`]);
  const headers = ["TOOL", "CALLS", "CALL %", "CHARS", "CHAR %"];
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((x, i) => (i === 0 ? x.padEnd(widths[i]!) : x.padStart(widths[i]!))).join("  ");
  const more = g.tools.length > top ? [c.dim(`… ${g.tools.length - top} more tools (--json for all)`)] : [];
  return [c.bold(head), c.dim(line(headers)), ...rows.map(line), ...more].join("\n");
}

async function contextCmd(opts: UsageOptions): Promise<void> {
  const sinceArg = opts.since ?? "7d";
  const since = parseSince(sinceArg);
  const config = loadConfig();
  const report = await collectContext({ wolvesRoot: config.wolvesRoot, hosts: [], localHost: LOCAL_HOST }, since);
  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    return;
  }
  const spawnShare = report.main.toolCalls > 0 ? ((report.main.spawns / report.main.toolCalls) * 100).toFixed(1) : "0";
  console.log(`\n  ${c.bold(`Main-context share — local wolves, ${since ? `since ${sinceArg}` : "all time"}`)}\n`);
  console.log(formatContextGroup("MAIN sessions", report.main).replace(/^/gm, "  ") + "\n");
  console.log(`  Subagent spawns: ${report.main.spawns} of ${report.main.toolCalls} main tool calls (${spawnShare}%)\n`);
  console.log(formatContextGroup("SUBAGENT sessions (for comparison)", report.subagent).replace(/^/gm, "  ") + "\n");
  console.log(c.dim("  Reads live session files, not the ledger. Chars = tool-result text in context.") + "\n");
}

export async function usageCmd(arg: string | undefined, opts: UsageOptions): Promise<void> {
  const ledgerDir = opts.ledgerDir ?? defaultLedgerDir();
  switch (arg) {
    case "context":
      return contextCmd(opts);
    case "ingest":
      throw new Error("usage ingest is gone: wolfd ingests into the ledger after each turn (nothing else reads the session sources)");
  }
  const wolf = arg;
  const by = opts.by ?? "wolf";
  if (!isGroupBy(by)) throw new Error(`--by: expected one of ${GROUP_BYS.join(", ")}, got "${by}"`);
  const sinceArg = opts.since ?? "7d";
  const since = parseSince(sinceArg);

  // Old rows carry only `conv-<id>`: resolve their thread from each wolf's map at read time (the ledger is not touched).
  const denOf = opts.denOf ?? ((w: string) => path.join(localWolfDir(loadConfig(), w), "den"));
  const maps = new Map<string, ReturnType<typeof createConvThreadMap>>();
  const mapFor = (w: string) => {
    if (!maps.has(w)) maps.set(w, createConvThreadMap({ file: convThreadsFile(denOf(w)) }));
    return maps.get(w);
  };
  const report = aggregate(
    resolveThreads(
      readLedger(
        ledgerDir,
        since,
        priceOverrideFromEnv(process.env, (l) => console.error(l)),
      ),
      mapFor,
    ),
    by,
    { since, wolf, ...(opts.thread ? { thread: opts.thread } : {}) },
  );

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    return;
  }

  const scope = wolf ? `${wolf}, ` : "";
  const window = since ? `since ${sinceArg} (${since.toLocaleString()})` : "all time";
  console.log(`\n  ${c.bold(`Model usage — ${scope}${window}, by ${by}`)}\n`);
  if (report.rows.length === 0) console.log("  No model calls in this window.");
  else console.log(formatReport(report).replace(/^/gm, "  "));
  const unpriced = report.total.unpriced;
  console.log();
  if (unpriced > 0) console.log(c.yellow(`  ${unpriced} call(s) unpriced (model not in the pi-ai catalog)`));
  console.log(c.dim(`  ledger: ${ledgerDir}`));
  console.log(
    c.dim("  Cost API = real price paid · Plug-in · est. = API-equivalent of plug-in calls (not paid) · local models are free · the kinds are never summed") +
      "\n",
  );
}
