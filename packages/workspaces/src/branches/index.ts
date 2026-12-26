import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { commitTime, createExec, hasExtraIgnored, isMerged, listWorktrees, numstatAgainst, treeOf, type Exec, type Worktree } from "./git.js";
import { assessHealth } from "./health.js";
import { computeStats, newStatsCache, type StatsCache } from "./stats.js";
import type { BranchNode, Health, Owner, Stats } from "./types.js";

export * from "./types.js";
export { assessHealth, type HealthFacts } from "./health.js";
export type { Exec } from "./git.js";

export interface BranchTracker {
  on(event: "change", fn: (ev: { setId: string; paths: string[]; version: number }) => void): () => void;
  getSet(id: string): { root: string } | undefined;
}

export interface BranchIndexOptions {
  /** Threads and sub-agents with the worktree each works in (a callback into the server registry). */
  owners: () => Owner[];
  tracker?: BranchTracker;
  now?: () => number;
  staleDays?: number;
  exec?: Exec;
  /** A first tree() with no cache returns pending nodes after this long (default 20 s). */
  capMs?: number;
  debounceMs?: number;
  /** A burst of tracker events is flushed after this long at the latest (default 3 s). */
  maxWaitMs?: number;
  /** Dirty or live worktrees get their git status re-read after this long even when git did not move (default 30 s). */
  statusTtlMs?: number;
  /** A worktree must be idle this long before it can be safe to delete (default 1 h). */
  graceMs?: number;
}

export interface BranchIndex {
  /**
   * Lazy: nothing runs until called. Serves the cached tree and refreshes in the background when git moved.
   * `fresh: true` waits for a full recompute and is uncapped: it can block as long as slow git takes.
   */
  tree(workspaceRoot: string, opts?: { fresh?: boolean }): Promise<BranchNode>;
  /** Forget the cached facts of one worktree (or all) so the next refresh recomputes them. */
  invalidate(path?: string): void;
  on(event: "update", fn: (root: string) => void): () => void;
  close(): void;
}

/** statsKey (HEAD + worktree stamp) guards stats; mergeKey (HEAD + parent sha) guards merged and delta. */
interface Facts {
  statsKey: string;
  mergeKey?: string;
  stats: Stats;
  dirty: boolean;
  merged?: boolean;
  commit?: number;
  dirtyMtime?: number;
  checkedAt: number;
}
interface Entry {
  tree: BranchNode;
  stamp: string;
  sig: string;
  gitdirs: string[];
  recheckAt: number;
  safeAt: Map<string, number>;
}

const real = async (p: string) => {
  try {
    return await realpath(p);
  } catch {
    return resolve(p);
  }
};
const mtime = async (p: string) => {
  try {
    return String((await stat(p)).mtimeMs);
  } catch {
    return "-";
  }
};
const yieldLoop = () => new Promise<void>((r) => setImmediate(r));
const emptyStats: Stats = { files: 0, lines: 0, testLines: 0 };
const noHealth = (): Health => ({ stale: false, unmerged: false, dirty: false, orphan: false, unknown: false, live: false, safeToDelete: false, reasons: [] });

export function createBranchIndex(opts: BranchIndexOptions): BranchIndex {
  const own = opts.exec ? undefined : createExec();
  const exec = opts.exec ?? own!.exec;
  const now = opts.now ?? Date.now;
  const staleDays = opts.staleDays ?? 7;
  const capMs = opts.capMs ?? 20_000;
  const debounceMs = opts.debounceMs ?? 500;
  const maxWaitMs = opts.maxWaitMs ?? 3_000;
  const statusTtlMs = opts.statusTtlMs ?? 30_000;
  const graceMs = opts.graceMs ?? 3_600_000;
  const cache: StatsCache = newStatsCache();
  const facts = new Map<string, Facts>();
  const entries = new Map<string, Entry>();
  const inflight = new Map<string, { p: Promise<BranchNode>; force: boolean }>();
  const followUp = new Map<string, Promise<BranchNode>>();
  const baseTrees = new Map<string, string>();
  let chain: Promise<unknown> = Promise.resolve();
  let burstStart = 0;
  const progress = new Map<string, BranchNode>();
  const lastEvent = new Map<string, number>();
  const dirtyNodes = new Set<string>();
  const marking = new Set<string>();
  const gitdirCache = new Map<string, string>();
  const listeners = new Set<(root: string) => void>();
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  async function gitdirOf(wt: string): Promise<string> {
    const hit = gitdirCache.get(wt);
    if (hit) return hit;
    let dir = join(wt, ".git");
    try {
      if ((await stat(dir)).isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(await readFile(dir, "utf8"));
        if (m) dir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(wt, m[1].trim());
      }
    } catch {
      /* not a repo: stamp is "-" */
    }
    gitdirCache.set(wt, dir);
    return dir;
  }
  async function commonDir(gd: string): Promise<string> {
    try {
      const c = (await readFile(join(gd, "commondir"), "utf8")).trim();
      return resolve(gd, c);
    } catch {
      return gd;
    }
  }
  async function refMtimes(dir: string, out: string[]): Promise<void> {
    let ents;
    try {
      ents = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.isDirectory()) await refMtimes(join(dir, e.name), out);
      else out.push(await mtime(join(dir, e.name)));
    }
  }
  /** Stat-only stamp of one worktree: its HEAD and index files. */
  async function wtStamp(wt: string): Promise<string> {
    const gd = await gitdirOf(wt);
    return `${await mtime(join(gd, "HEAD"))}/${await mtime(join(gd, "index"))}`;
  }
  /** Stat-only stamp of everything git could have moved: refs, packed-refs, the worktree list and each worktree's HEAD and index. */
  async function globalStamp(wts: string[]): Promise<string> {
    if (!wts.length) return "";
    const cd = await commonDir(await gitdirOf(wts[0]));
    const refs: string[] = [];
    await refMtimes(join(cd, "refs", "heads"), refs);
    const parts = [await mtime(join(cd, "packed-refs")), await mtime(join(cd, "worktrees")), refs.join(","), ...(await Promise.all(wts.map(wtStamp)))];
    return parts.join("|");
  }
  const ownersSig = (os: Owner[]) =>
    os
      .map((o) => `${o.path}:${o.threadId}:${o.live}`)
      .sort()
      .join(";");

  async function factsFor(
    w: Worktree,
    rp: string,
    isBase: boolean,
    parentSha: string | undefined,
    force: boolean,
    live: boolean,
  ): Promise<{ f: Facts; unknownReason?: string }> {
    let unknownReason: string | undefined;
    if (w.detached || !w.branch) unknownReason = "detached HEAD";
    else if (!isBase && !parentSha) unknownReason = "base branch is missing";
    const statsKey = `${w.head}|${await wtStamp(rp)}`;
    const mergeKey = `${w.head}|${parentSha ?? ""}`;
    const hit = facts.get(rp);
    const expired = !!hit && (hit.dirty || live || hit.merged === true) && now() - hit.checkedAt >= statusTtlMs;
    const reuse = !force && !!hit && hit.statsKey === statsKey && !dirtyNodes.has(rp) && !expired;
    dirtyNodes.delete(rp);
    let f: Facts = reuse ? hit! : { statsKey, stats: emptyStats, dirty: false, checkedAt: now() };
    try {
      if (!reuse) {
        const ws = await computeStats(exec, rp, cache, yieldLoop);
        f = {
          statsKey,
          stats: ws.stats,
          dirty: ws.dirty,
          checkedAt: now(),
          ...(ws.dirtyMtime !== undefined ? { dirtyMtime: ws.dirtyMtime } : {}),
          ...(hit && hit.mergeKey === mergeKey && !force ? { mergeKey, merged: hit.merged } : {}),
        };
        const c = await commitTime(exec, rp);
        if (c !== undefined) f.commit = c;
        if (hit?.stats.delta && f.mergeKey) f.stats = { ...f.stats, delta: hit.stats.delta };
      }
      if (f.commit === undefined && !unknownReason) unknownReason = "commit time unavailable";
      if (!unknownReason && !isBase && parentSha && f.mergeKey !== mergeKey) {
        let bt = baseTrees.get(parentSha);
        if (!bt) {
          bt = await treeOf(exec, rp, parentSha);
          baseTrees.set(parentSha, bt);
          if (baseTrees.size > 500) baseTrees.delete(baseTrees.keys().next().value!);
        }
        f = {
          ...f,
          stats: { ...f.stats, delta: await numstatAgainst(exec, rp, parentSha, w.head) },
          merged: await isMerged(exec, rp, parentSha, w.head, bt),
          mergeKey,
        };
      }
    } catch (e) {
      facts.delete(rp);
      return { f, unknownReason: `git failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
    }
    facts.set(rp, f);
    return { f, ...(unknownReason ? { unknownReason } : {}) };
  }

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  };
  async function gitdirTime(wt: string): Promise<number | undefined> {
    try {
      const st = await stat(await gitdirOf(wt));
      return Math.max(st.mtimeMs, st.birthtimeMs) || undefined;
    } catch {
      return undefined;
    }
  }
  /** Each owner goes to the worktree whose realpath is the longest prefix of the owner's own; one owner per thread id (sub-agent wins). */
  async function mapOwners(reals: string[]): Promise<Map<string, Owner>> {
    const byThread = new Map<string, Owner>();
    for (const o of opts.owners()) {
      const prev = byThread.get(o.threadId);
      if (!prev || (o.kind === "subagent" && prev.kind !== "subagent")) byThread.set(o.threadId, o);
    }
    const out = new Map<string, Owner>();
    for (const o of byThread.values()) {
      const p = await real(o.path);
      let best: string | undefined;
      for (const r of reals) if ((p === r || p.startsWith(r + sep)) && (!best || r.length > best.length)) best = r;
      if (!best) continue;
      const prev = out.get(best);
      if (!prev || (!prev.live && o.live) || (prev.live === o.live && o.kind === "subagent" && prev.kind !== "subagent")) out.set(best, o);
    }
    return out;
  }

  async function refresh(root: string, force: boolean): Promise<BranchNode> {
    const rootReal = root;
    const stampPaths: string[] = [];
    const sig = ownersSig(opts.owners());
    const t0 = now();
    const wsNode: BranchNode = { kind: "workspace", path: rootReal, stats: emptyStats, health: noHealth(), children: [], computedAt: t0 };
    let list: Worktree[];
    try {
      list = await listWorktrees(exec, root);
    } catch (e) {
      wsNode.health = { ...noHealth(), unknown: true, reasons: [`git failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200)] };
      return wsNode;
    }
    const reals = await Promise.all(list.map((w) => real(w.path)));
    stampPaths.push(...reals);
    const stamp = await globalStamp(reals);
    const ownerBy = await mapOwners(reals);
    const bi = Math.max(0, reals.indexOf(rootReal));
    const headOf = new Map(list.filter((w) => w.branch).map((w) => [w.branch!, w.head]));
    const nodes: BranchNode[] = list.map((w, i) => {
      const o = ownerBy.get(reals[i]);
      const kind = i === bi ? "base" : o?.kind === "subagent" || (!o && /^feat\/.+--.+/.test(w.branch ?? "")) ? "subagent" : "thread";
      const top = w.branch?.split("--")[0];
      const parentBranch = kind === "base" ? undefined : kind === "subagent" && top && top !== w.branch && headOf.has(top) ? top : list[bi].branch;
      return {
        kind,
        ...(w.branch ? { branch: w.branch } : {}),
        path: reals[i],
        ...(o ? { threadId: o.threadId } : {}),
        ...(o?.subagentId ? { subagentId: o.subagentId } : {}),
        ...(parentBranch ? { parentBranch } : {}),
        stats: emptyStats,
        health: noHealth(),
        children: [],
        computedAt: t0,
        pending: true,
      };
    });
    const assemble = (): BranchNode => {
      const byBranch = new Map(nodes.filter((n) => n.branch).map((n) => [n.branch!, n]));
      for (const n of nodes) n.children = [];
      for (const n of nodes) if (n.kind !== "base") (byBranch.get(n.parentBranch ?? "") ?? nodes[bi]).children.push(n);
      wsNode.children = [nodes[bi]];
      return wsNode;
    };
    progress.set(root, assemble());
    let recheckAt = Infinity;
    const safeAt = new Map<string, number>();
    for (let i = 0; i < list.length; i++) {
      const n = nodes[i];
      const o = ownerBy.get(reals[i]);
      const { f, unknownReason } = await factsFor(
        list[i],
        reals[i],
        n.kind === "base",
        n.parentBranch ? headOf.get(n.parentBranch) : undefined,
        force,
        !!o?.live,
      );
      const ev = lastEvent.get(reals[i]);
      const lastChange = Math.max(f.commit ?? 0, f.dirtyMtime ?? 0, ev ?? 0) || undefined;
      const activity = Math.max(f.commit ?? 0, ev ?? 0, (await gitdirTime(reals[i])) ?? 0) || undefined;
      n.stats = { ...f.stats, ...(lastChange ? { lastChange } : {}) };
      const hf = {
        isBase: n.kind === "base",
        ...(unknownReason ? { unknownReason } : {}),
        statusFresh: now() - f.checkedAt <= statusTtlMs,
        dirty: f.dirty,
        ...(f.merged !== undefined ? { merged: f.merged } : {}),
        hasOwner: !!o,
        liveOwner: !!o?.live,
        ...(activity ? { lastActivity: activity } : {}),
        graceMs,
        now: now(),
        staleDays,
      };
      n.health = assessHealth(hf);
      if (n.health.safeToDelete) {
        let extra = true;
        try {
          extra = await hasExtraIgnored(exec, reals[i]);
        } catch {
          /* unknown: block */
        }
        if (extra) n.health = assessHealth({ ...hf, ignoredFiles: true });
      }
      if ((f.dirty || o?.live || n.health.safeToDelete) && !unknownReason) recheckAt = Math.min(recheckAt, f.checkedAt + statusTtlMs);
      if (n.health.safeToDelete) safeAt.set(reals[i], f.checkedAt);
      n.computedAt = now();
      delete n.pending;
      await yieldLoop();
    }
    const tree = assemble();
    entries.set(root, { tree, stamp, sig, gitdirs: stampPaths, recheckAt, safeAt });
    const known = new Set([...entries.values()].flatMap((e) => e.gitdirs));
    for (const d of dirtyNodes) if (!known.has(d)) dirtyNodes.delete(d);
    for (const k of gitdirCache.keys()) if (!known.has(k)) gitdirCache.delete(k);
    for (const k of facts.keys()) if (!known.has(k)) facts.delete(k);
    return tree;
  }

  function start(root: string, force = false): Promise<BranchNode> {
    const running = inflight.get(root);
    if (running && (!force || running.force)) return running.p;
    if (running) {
      // fresh must not join a non-forced run: queue one forced follow-up.
      let f = followUp.get(root);
      if (!f) {
        f = running.p
          .catch(() => undefined)
          .then(() => {
            followUp.delete(root);
            return start(root, true);
          });
        followUp.set(root, f);
      }
      return f;
    }
    const p = enqueue(() => refresh(root, force))
      .then((t) => {
        if (!closed) for (const l of listeners) l(root);
        return t;
      })
      .finally(() => {
        inflight.delete(root);
        progress.delete(root);
      });
    inflight.set(root, { p, force });
    return p;
  }

  const unsubTracker = opts.tracker?.on("change", (ev) => {
    const set = opts.tracker?.getSet(ev.setId);
    if (!set) return;
    void real(set.root).then((r) => {
      if (closed) return;
      lastEvent.set(r, now());
      marking.add(r);
      clearTimeout(timer);
      if (!burstStart) burstStart = now();
      timer = setTimeout(
        () => {
          burstStart = 0;
          for (const m of marking) dirtyNodes.add(m);
          marking.clear();
          for (const root of entries.keys()) void start(root).catch(() => {});
        },
        Math.min(debounceMs, Math.max(0, maxWaitMs - (now() - burstStart))),
      );
      timer.unref?.();
    });
  });

  /** Safe-to-delete from a status older than the TTL is withheld until the recheck lands. */
  function serve(e: Entry): BranchNode {
    const stale = (n: BranchNode) => n.health.safeToDelete && now() >= (e.safeAt.get(n.path) ?? 0) + statusTtlMs;
    const walk = (n: BranchNode): BranchNode => {
      const kids = n.children.map(walk);
      if (!stale(n)) return kids.some((k, i) => k !== n.children[i]) ? { ...n, children: kids } : n;
      return {
        ...n,
        children: kids,
        health: { ...n.health, safeToDelete: false, reasons: [...n.health.reasons.filter((r) => !r.startsWith("safe to delete")), "status stale"] },
      };
    };
    return walk(e.tree);
  }

  return {
    async tree(rawRoot, o) {
      const root = await real(rawRoot);
      const e = entries.get(root);
      if (e && o?.fresh) return start(root, true);
      if (e) {
        const same =
          (await globalStamp(e.gitdirs)) === e.stamp && ownersSig(opts.owners()) === e.sig && !e.gitdirs.some((d) => dirtyNodes.has(d)) && now() < e.recheckAt;
        if (!same) void start(root).catch(() => {});
        return serve(e);
      }
      try {
        await stat(join(root, ".git"));
      } catch {
        throw new Error(`not a git worktree: ${rawRoot}`);
      }
      const p = start(root, !!o?.fresh);
      let timeout: NodeJS.Timeout | undefined;
      const capped = new Promise<undefined>((r) => {
        timeout = setTimeout(() => r(undefined), capMs);
        timeout.unref?.();
      });
      const t = await Promise.race([p, capped]);
      clearTimeout(timeout);
      return (
        t ?? progress.get(root) ?? { kind: "workspace", path: root, stats: emptyStats, health: noHealth(), children: [], computedAt: now(), pending: true }
      );
    },
    invalidate(path) {
      if (path) void real(path).then((r) => dirtyNodes.add(r));
      else for (const e of entries.values()) for (const g of e.gitdirs) dirtyNodes.add(g);
    },
    on(_e, fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    close() {
      closed = true;
      own?.kill();
      clearTimeout(timer);
      unsubTracker?.();
      listeners.clear();
    },
  };
}
