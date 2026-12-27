/**
 * wolfpack graph [--workspace <id>] [--json] [--watch]
 * wolfpack activity [--verb] [--actor] [--target <graph-id|kind:id>] [--workspace] [--since] [--until] [--limit] [--json] [--follow]
 *
 * The pack graph snapshot (GET /v1/graph) and the merged Activity history (GET /v1/activity/history), read through the SDK only.
 * --watch / --follow subscribe to the hub events (`graph.changed`, `stream.resync`, `activity.recorded`) and stop on abort.
 */
import {
  ACTIVITY_TARGET_KINDS,
  packGraphIdToActivityTarget,
  type ActivityHistoryPage,
  type ActivityHistoryQuery,
  type ActivityHistoryRowWire,
  type PackGraph,
} from "@wolfpack/protocol";
import { UsageError } from "../cli/parse.js";

/** What the two commands read from the hub; `realGraphActivityDeps` backs it with the V1 SDK. */
export interface GraphActivityClient {
  getGraph(opts: { workspace?: string }): Promise<PackGraph>;
  getActivityHistory(query: ActivityHistoryQuery): Promise<ActivityHistoryPage>;
  watchHubEvents(opts: { signal?: AbortSignal }): AsyncIterable<{ type: string }>;
}
export interface GraphActivityDeps {
  client: GraphActivityClient;
  write: (s: string) => void;
  now?: () => number;
}

/**
 * Events that make --watch / --follow refetch. `graph.changed` and `activity.recorded` are the primary triggers; `work.changed`, `kb.changed`
 * and resync stay as fallbacks (the structure and history derive from them, and an older hub does not send the F11 events).
 */
const GRAPH_TRIGGERS = new Set<string>(["graph.changed", "work.changed", "kb.changed", "resync", "stream.resync"]);
const ACTIVITY_TRIGGERS = new Set<string>(["activity.recorded", "work.changed", "kb.changed", "resync", "stream.resync"]);

const DEFAULT_LIMIT = 50;
const FOLLOW_LIMIT = 20;

/** ISO date-time, or a relative age (30s, 15m, 1h, 2d, 1w) counted back from `now`. Returns epoch ms. */
export function parseTime(value: string, now: number): number {
  const rel = /^(\d+)([smhdw])$/.exec(value);
  if (rel) return now - Number(rel[1]) * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[rel[2] as "s"];
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new UsageError(`bad time "${value}": use an ISO date or a relative age like 1h, 2d`);
  return t;
}

/** A graph node id (`ent:x`, `work:x`, `mach:x`...) or `kind:id` with an Activity target kind. */
export function parseTarget(value: string): { targetKind: string; targetId: string } {
  const g = packGraphIdToActivityTarget(value);
  if (g) return { targetKind: g.kind, targetId: g.id };
  const i = value.indexOf(":");
  const kind = value.slice(0, i);
  if (i > 0 && i < value.length - 1 && (ACTIVITY_TARGET_KINDS as readonly string[]).includes(kind)) return { targetKind: kind, targetId: value.slice(i + 1) };
  throw new UsageError(`--target wants a graph id (ent:..., work:..., mach:...) or kind:id with kind one of ${ACTIVITY_TARGET_KINDS.join(", ")}`);
}

function renderGraph(g: PackGraph): string {
  const kinds = new Map<string, PackGraph["nodes"]>();
  for (const n of g.nodes) kinds.set(n.kind, [...(kinds.get(n.kind) ?? []), n]);
  const lines = [`${g.pack}: ${g.nodes.length} nodes, ${g.edges.length} edges`, [...kinds].map(([k, ns]) => `${k} ${ns.length}`).join(", ")];
  for (const [k, ns] of kinds) {
    lines.push("", `${k} (${ns.length})`);
    const w = Math.max(...ns.map((n) => n.id.length));
    const lw = Math.max(...ns.map((n) => n.label.length));
    for (const n of ns) {
      const counts = Object.entries(n.counts ?? {})
        .map(([a, b]) => `${a}=${b}`)
        .join(" ");
      lines.push(`  ${[n.id.padEnd(w), n.label.padEnd(lw), (n.status ?? "").padEnd(9), counts].join("  ").trimEnd()}`);
    }
  }
  return lines.join("\n");
}

export async function graphCmd(d: GraphActivityDeps, opts: { workspace?: string; json?: boolean; watch?: boolean; signal?: AbortSignal }): Promise<void> {
  const show = async (): Promise<void> => {
    const g = await d.client.getGraph(opts.workspace ? { workspace: opts.workspace } : {});
    d.write(opts.json ? `${JSON.stringify(g, null, 2)}\n` : `${renderGraph(g)}\n`);
  };
  await show();
  if (!opts.watch) return;
  for await (const e of d.client.watchHubEvents({ signal: opts.signal })) {
    if (!GRAPH_TRIGGERS.has(e.type)) continue;
    if (!opts.json) d.write("\n");
    await show();
  }
}

const who = (r: ActivityHistoryRowWire): string =>
  r.actor ? `${r.actor.kind}${r.actor.wolf ? `:${r.actor.wolf}` : r.actor.subagent ? `:${r.actor.subagent}` : ""}` : "-";
function renderRow(r: ActivityHistoryRowWire): string {
  return [new Date(r.ts).toISOString(), who(r), r.verb, r.target ? `${r.target.kind}:${r.target.id}` : "-", r.workspace ?? r.domain ?? "-"].join("  ");
}

export interface ActivityOptions {
  verb?: string;
  actor?: string;
  target?: string;
  workspace?: string;
  since?: string;
  until?: string;
  limit?: number;
  json?: boolean;
  follow?: boolean;
  signal?: AbortSignal;
}

export async function activityCmd(d: GraphActivityDeps, opts: ActivityOptions): Promise<void> {
  const now = (d.now ?? Date.now)();
  const filter: Record<string, string | number> = {};
  if (opts.verb) filter.verb = opts.verb;
  if (opts.actor) filter.actor = opts.actor;
  if (opts.target) Object.assign(filter, parseTarget(opts.target));
  if (opts.workspace) filter.workspace = opts.workspace;
  if (opts.since) filter.since = parseTime(opts.since, now);
  if (opts.until) filter.until = parseTime(opts.until, now);
  const limit = opts.limit ?? (opts.follow ? FOLLOW_LIMIT : DEFAULT_LIMIT);
  if (!Number.isInteger(limit) || limit < 1) throw new UsageError("--limit must be a positive integer");

  const rows: ActivityHistoryRowWire[] = [];
  let cursor: string | undefined;
  while (rows.length < limit) {
    const page: ActivityHistoryPage = await d.client.getActivityHistory({ ...filter, limit: limit - rows.length, ...(cursor ? { cursor } : {}) });
    rows.push(...page.items.slice(0, limit - rows.length));
    cursor = page.next ?? undefined;
    if (!cursor || page.items.length === 0) break;
  }
  const seen = new Set(rows.map((r) => r.id));
  const print = (rs: ActivityHistoryRowWire[]) =>
    d.write(opts.json ? rs.map((r) => `${JSON.stringify(r)}\n`).join("") : rs.map((r) => `${renderRow(r)}\n`).join(""));
  if (opts.json && !opts.follow) d.write(`${JSON.stringify(rows, null, 2)}\n`);
  else print(rows);
  if (!opts.follow) return;

  for await (const e of d.client.watchHubEvents({ signal: opts.signal })) {
    if (!ACTIVITY_TRIGGERS.has(e.type)) continue;
    const page = await d.client.getActivityHistory({ ...filter, since: Math.max(Number(filter.since ?? 0), now - 60_000), limit: FOLLOW_LIMIT });
    const fresh = page.items.filter((r) => !seen.has(r.id)).reverse();
    for (const r of fresh) seen.add(r.id);
    print(fresh);
  }
}

/** The real client: the hub from the global flags, through the SDK. */
export async function realGraphActivityDeps(ctx: import("../cli/table.js").Ctx): Promise<GraphActivityDeps> {
  const [{ createV1Client }, { resolveAuth }] = await Promise.all([import("@wolfpack/client"), import("../cli/resolve.js")]);
  const r = resolveAuth(ctx);
  const v1 = createV1Client({ baseUrl: r.hub, ...(r.token ? { token: r.token } : {}) });
  const client: GraphActivityClient = {
    getGraph: (o) => v1.graph.get(o.workspace ? { query: { workspace: o.workspace } } : undefined),
    getActivityHistory: (query) => v1.activity.history({ query }),
    watchHubEvents: (o) => v1.events.stream(undefined, o.signal ? { signal: o.signal } : {}),
  };
  return { client, write: (s) => void process.stdout.write(s) };
}
