import { buildKbGraph, warmKbGraph, type KbWorkSource } from "@wolfpack/kb-read/graph";
import { buildGraph } from "@wolfpack/protocol/graph";
import { createGraphCache, graphKbEntries, loadGraphWorkItems, DEFAULT_GRAPH_MAX_ENTRIES } from "../../services/graph/graph-snapshot.js";
import { loadMergedWorkStateAsync, queryWorkItems } from "../../services/work/work-reads.js";
import { declaredWorkspaces } from "../../ports/pack-file.js";
import { storedAdapterKindSync } from "../../services/workspaces/workspace-shapes.js";
import type { AuthIdentity } from "../../services/auth/auth.js";
import type { HubCtx } from "../context.js";
import { HubError } from "../errors.js";
import { UnknownDomainError, listDomainDirs } from "@wolfpack/kb-read/graph";
import { parseBody, send } from "../http.js";
import { GraphPositionsBodySchema } from "@wolfpack/protocol";
import type { Handler } from "../router.js";

/** The caches are single instances per hub (one state per ctx), as they were when they lived in createHubServer's closure. */
interface GraphState {
  kbGraphCache: Map<string, { at: number; body: string }>;
  kbGraphInflight: Map<string, Promise<string>>;
  fallbackLogged: boolean;
  graphCache: ReturnType<typeof createGraphCache>;
}
const states = new WeakMap<HubCtx, GraphState>();
function st(ctx: HubCtx): GraphState {
  let s = states.get(ctx);
  if (!s) {
    s = {
      kbGraphCache: new Map(),
      kbGraphInflight: new Map(),
      fallbackLogged: false,
      graphCache: createGraphCache(ctx.opts.graph ?? {}, () => (ctx.opts.now ?? Date.now)()),
    };
    states.set(ctx, s);
  }
  return s;
}
const KB_GRAPH_TTL_MS = 30_000; // safety net: a write path that skips the work revision still shows within this
/**
 * The graph of the hub's read-only KB copy for `domains`, cached on the per-domain KB revisions AND the work revision
 * (bumped on every work write; work files are not KB revisions, so without it a changed work item stayed stale), for at most 30 s.
 */
function kbGraphBody(ctx: HubCtx, domains: string[], domain: string | undefined, archivedWork: boolean): Promise<string> {
  const { revisions, workRev } = ctx;
  const rev0 = domains
    .map((d) => {
      try {
        const h = revisions.head(d);
        return `${d}:${h.epoch}:${h.revision}`;
      } catch {
        return d;
      }
    })
    .join(",");
  const k0 = JSON.stringify([domains, domain ?? null, archivedWork, rev0, workRev.n]);
  let p = st(ctx).kbGraphInflight.get(k0); // concurrent misses for one key share one build
  if (!p) {
    p = kbGraphBodyBuild(ctx, domains, domain, archivedWork).finally(() => st(ctx).kbGraphInflight.delete(k0));
    st(ctx).kbGraphInflight.set(k0, p);
  }
  return p;
}
async function kbGraphBodyBuild(ctx: HubCtx, domains: string[], domain: string | undefined, archivedWork: boolean): Promise<string> {
  const { revisions, workRev, opts, roots } = ctx;
  const rev = domains
    .map((d) => {
      try {
        const h = revisions.head(d);
        return `${d}:${h.epoch}:${h.revision}`;
      } catch {
        return d;
      }
    })
    .join(",");
  const key = JSON.stringify([domains, domain ?? null, archivedWork, rev, workRev.n]);
  const now = (opts.now ?? Date.now)();
  const hit = st(ctx).kbGraphCache.get(key);
  if (hit !== undefined && now - hit.at < KB_GRAPH_TTL_MS) return hit.body;
  // The work comes from the hub's merged work state (KB files plus the ledger), not the KB copy's files: those are a stale export
  // that never carries the archived or graduated flags. The reads are mtime-cached, and a failed read falls back to the files.
  let work: KbWorkSource[] | undefined;
  try {
    work = [];
    for (const d of domain ? [domain] : domains) {
      for (const i of (await loadMergedWorkStateAsync(roots, d)).values())
        work.push({
          id: i.id as string,
          domain: d,
          title: i.title,
          kind: i.kind as string,
          stage: i.stage as string,
          archived: i.archived === true,
          graduated: i.graduated ?? null,
          partOf: (i.partOf as string | null) ?? null,
          dependsOn: (i.dependsOn ?? []) as string[],
          assignee: i.assignee as string,
          updated: i.updated as string,
        });
    }
  } catch (e) {
    work = undefined;
    if (!st(ctx).fallbackLogged) {
      st(ctx).fallbackLogged = true;
      console.error(`hubd: kb graph: work state unreadable, falling back to the KB copy's work files: ${(e as Error).message}`);
    }
  }
  await warmKbGraph(roots, { onlyDomains: domains }); // parse off the event loop; the sync build below then only stats
  const body = JSON.stringify(
    buildKbGraph(roots, {
      declared: declaredWorkspaces(opts.dataDir),
      onlyDomains: domains,
      ...(domain ? { domain } : {}),
      archivedWork,
      ...(work ? { work } : {}),
    }),
  );
  if (st(ctx).kbGraphCache.size >= 16) st(ctx).kbGraphCache.delete(st(ctx).kbGraphCache.keys().next().value as string);
  st(ctx).kbGraphCache.set(key, { at: now, body });
  return body;
}

/**
 * The pack structure snapshot for GET /v1/graph. `workspace` narrows to one workspace; a worker token sees only the workspaces its host's
 * wolves subscribe to, the wolves on its own host, and that host. A workspace the caller may not see answers exactly like one that does not exist.
 */
/** counts.git / counts.folder only for an explicit adapter: a workspace with no stored shape says nothing. */
const adapterMarks = (kind: string | undefined): { git?: true; folder?: true } => (kind === "git" ? { git: true } : kind === "folder" ? { folder: true } : {});
async function graphBody(ctx: HubCtx, id: AuthIdentity | undefined, workspace: string | undefined): Promise<string> {
  const { registry, roots, revisions, workRev, opts, readableKbDomains } = ctx;
  const pack = await registry.readPack();
  const worker = id?.kind === "worker";
  let visible = worker ? readableKbDomains(id) : [...new Set<string>([...listDomainDirs(roots.kbBase), ...Object.keys(pack?.workspaces ?? {})])].sort();
  if (workspace !== undefined) {
    if (!visible.includes(workspace)) throw new HubError("not_found", "workspace not found");
    visible = [workspace];
  }
  const rev = visible
    .map((d) => {
      try {
        const h = revisions.head(d);
        return `${d}:${h.epoch}:${h.revision}`;
      } catch {
        return d;
      }
    })
    .join(",");
  const key = JSON.stringify([worker ? ["worker", id?.hostId ?? null] : "all", visible, rev, workRev.n, pack?.revision ?? null]);
  await warmKbGraph(roots, { onlyDomains: visible });
  return st(ctx).graphCache.get(key, () => {
    const shown = new Set(visible);
    const wolves = (registry.list("wolves") as { name: string; host?: string; domains?: string[]; status?: string }[]).filter(
      (w) =>
        w.status !== "retired" &&
        w.host !== undefined &&
        (!worker || w.host === id?.hostId) &&
        (workspace === undefined || (w.domains ?? []).includes(workspace)),
    );
    const machineIds = new Set(wolves.map((w) => w.host as string));
    if (!worker && workspace === undefined) {
      for (const h of registry.list("hosts") as { name: string }[]) machineIds.add(h.name);
      for (const m of Object.keys(pack?.machines ?? {})) machineIds.add(m);
    }
    if (worker && id?.hostId !== undefined) machineIds.add(id.hostId);
    const kb = visible.length === 0 ? undefined : buildKbGraph(roots, { declared: declaredWorkspaces(opts.dataDir), onlyDomains: visible });
    const entries = (kb?.nodes ?? [])
      .filter((n) => n.kind === "entry" && n.domain !== undefined)
      .map((n) => ({ id: n.id.slice(4), domain: n.domain as string, title: n.label, ...(n.updated ? { updated: n.updated } : {}) }));
    return JSON.stringify(
      buildGraph({
        pack: pack?.pack.id ?? "pack",
        at: (opts.now ?? Date.now)(),
        machines: [...machineIds].sort().map((m) => ({ id: m })),
        workspaces: [...shown].sort().map((w) => ({
          id: w,
          ...adapterMarks(storedAdapterKindSync(opts.dataDir, w)),
          ...(pack?.workspaces?.[w]?.label ? { label: pack.workspaces[w]!.label } : {}),
        })),
        wolves: wolves.map((w) => ({ name: w.name, machine: w.host as string, workspaces: (w.domains ?? []).filter((d) => shown.has(d)) })),
        threads: [], // the hub keeps no thread inventory; thread nodes arrive from the client's live layer
        kbEntries: graphKbEntries(entries, opts.graph?.maxEntries ?? DEFAULT_GRAPH_MAX_ENTRIES),
        workItems: loadGraphWorkItems(queryWorkItems(roots, visible, { includeArchived: false }).items, (opts.now ?? Date.now)(), opts.graph?.workTouchedDays),
      }),
    );
  });
}

export const KB_GRAPH_ROUTE_NAMES = ["hubGraph", "hubKbGraph", "hubGetGraphPositions", "hubPutGraphPositions"] as const;
type Name = (typeof KB_GRAPH_ROUTE_NAMES)[number];

export function createHubKbGraphRoutes(): Record<Name, Handler> {
  return {
    hubGraph: async (ctx, { res, url, identity }) => {
      const body = await graphBody(ctx, identity, url.searchParams.get("workspace") ?? undefined);
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return void res.end(body);
    },
    hubKbGraph: async (ctx, { res, url, identity }) => {
      const { roots, requireKbDomain, readableKbDomains } = ctx;
      const q = url.searchParams;
      const domain = q.get("domain") ?? undefined;
      const aw = q.get("archivedWork");
      if (aw !== null && aw !== "true" && aw !== "false" && aw !== "1" && aw !== "0")
        throw new HubError("invalid_request", "archivedWork must be true or false");
      const readable = readableKbDomains(identity);
      if (domain !== undefined) {
        requireKbDomain(identity, domain); // first: a worker cannot probe which domains exist
        if (!listDomainDirs(roots.kbBase).includes(domain)) throw new HubError("not_found", `domain ${domain.slice(0, 60)}`);
      }
      try {
        const body = await kbGraphBody(ctx, readable, domain, aw === "true" || aw === "1");
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        return void res.end(body);
      } catch (e) {
        if (e instanceof UnknownDomainError) throw new HubError("not_found", `domain ${e.domain.slice(0, 60)}`);
        throw e;
      }
    },
    hubGetGraphPositions: async (ctx, { res, identity }) => {
      const { graphPositions } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity);
      return send(res, 200, { positions: await graphPositions.get() });
    },
    hubPutGraphPositions: async (ctx, { req, res, identity }) => {
      const { graphPositions, readBody } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity);
      const body = parseBody(GraphPositionsBodySchema, await readBody(req));
      return send(res, 200, { stored: await graphPositions.merge(body.positions) });
    },
  };
}
