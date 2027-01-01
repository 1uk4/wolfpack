/**
 * Workspace state of one wolfd: the change tracker and branch index, per-thread change sets, the Workspace API deps, ops and
 * events, workspace contexts and the roots the console is viewing.
 */
import { dirname, join } from "node:path";
import { workspace } from "../adapters/workspace.js";
import { ThreadRuntime } from "../threads/thread.js";
import { createWorkspaceEvents, type WorkspaceEvents } from "./workspace-events.js";
import { createWorkspaceOps, type WorkspaceOps } from "./workspace-ops.js";
import {
  createContextCache,
  createWorkspaceNameCache,
  contextRoots,
  maxActiveRoots,
  watcherBudget,
  loadContexts,
  type WsContext,
} from "./workspace-contexts.js";
import { createWorkspaceApiState, type WorkspaceApiDeps } from "./workspace-api.js";
import type { BranchIndex, Owner, ChangeTracker } from "../ports/workspace.js";
import { createViewedRoots } from "./viewed-roots.js";
import { clearChangeHook, setChangeHook, type ChangeHook } from "@wolfpack/engine/tools/change-hook.js";
import type { Children } from "../children/children.js";
import { loadThreads } from "../threads/threads.js";
import type { ChildRecord } from "../children/store/subagent-store.js";
import type { WolfServerOptions } from "../lifecycle/options.js";

export interface WorkspaceWiringDeps {
  name: string;
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  dormant(): ReadonlyMap<string, { closed: boolean }>;
  boot: string;
  subagents(): Children | undefined;
  recordOf(threadId: string): ChildRecord | undefined;
  records(): readonly ChildRecord[];
  locate(t: Pick<ThreadRuntime, "summary">): Promise<{ dir: string; base?: string } | undefined>;
}

export class WorkspaceWiring {
  /** Live change sets (edit journal, watcher, snapshots under <den>/changes). Read by the Workspace API: listSets, getSet, on("change"). */
  readonly changes: ChangeTracker | undefined;
  /** Branch tree of the workspace (worktrees, stats, health). Lazy: no git runs until tree() is called. */
  readonly branches: BranchIndex | undefined;
  readonly nameCache = createWorkspaceNameCache();
  private changeHook: ChangeHook | undefined;
  private readonly changeSets = new Map<string, Promise<string | undefined>>();
  private wsEvents?: WorkspaceEvents;
  private wsOps?: WorkspaceOps;
  private ctxCache?: ReturnType<typeof createContextCache>;
  private viewedRoots?: ReturnType<typeof createViewedRoots>;
  private readonly wsApiState = createWorkspaceApiState();
  private ownersCache?: { at: number; v: Owner[] };

  constructor(private readonly d: WorkspaceWiringDeps) {
    const opts = d.opts;
    if (opts.den) {
      const den = opts.den;
      const tracker = workspace().createChangeTracker({
        denDir: den,
        unread: [join(den, "connections")],
        watchDelayMs: 5000,
        log: (m) => console.warn(`[wolfd] ${m}`),
      });
      this.changes = tracker;
      this.branches = workspace().createBranchIndex({ tracker, owners: () => this.branchOwners() });
      const hook: ChangeHook = {
        touch: async (threadId, abs, signal) => {
          const id = await this.changeSetOf(threadId);
          if (id && !signal?.aborted) await tracker.noteTouch(id, abs, signal);
        },
        bash: async (threadId, phase) => {
          const id = await this.changeSetOf(threadId);
          if (id && phase === "after") await tracker.noteBash(id);
        },
      };
      this.changeHook = hook;
      setChangeHook(hook);
    }
  }

  /**
   * The thread's change set, opened on first use (first write or bash), so spawning a thread or a worktree does no tracker
   * work and takes no snapshot. A sub-agent's set points at its parent's set. A tracker failure is reported and tracking skipped.
   */
  changeSetOf(threadId: string): Promise<string | undefined> {
    const known = this.changeSets.get(threadId);
    if (known) return known;
    const p: Promise<string | undefined> = (async () => {
      const tracker = this.changes;
      const t = this.d.threads.get(threadId);
      if (!tracker || !t) return undefined;
      try {
        const where = await this.d.locate(t);
        if (!where) return undefined;
        const rec = t.summary.kind === "subagent" ? this.d.recordOf(threadId) : undefined;
        const parentSetId = rec ? await this.changeSetOf(rec.parentThreadId) : undefined;
        // Same-root child (a sub-agent without its own worktree) shares the parent's cwd, so writes cannot be told apart:
        // it has no set of its own and its changes are part of the parent's set.
        const parentSet = parentSetId ? tracker.getSet(parentSetId) : undefined;
        if (parentSet && parentSet.root === where.dir) return parentSetId;
        const work = t.summary.boundWorkItem;
        const opened = tracker.openSet({
          threadId,
          root: where.dir,
          watch: true,
          ...(where.base ? { baseRef: where.base } : {}),
          ...(parentSetId ? { parentSetId } : {}),
          ...(work ? { workIds: [work] } : {}),
        });
        // The thread was closed while the set was opening: nobody will close it later.
        if (!this.changeSets.has(threadId)) {
          tracker.closeSet(opened.id);
          return undefined;
        }
        return opened.id;
      } catch (e) {
        this.d.opts.onError?.(e);
        return undefined;
      }
    })().then((id) => {
      if (!id && this.changeSets.get(threadId) === p) this.changeSets.delete(threadId);
      return id;
    });
    this.changeSets.set(threadId, p);
    return p;
  }

  events(): WorkspaceEvents {
    return (this.wsEvents ??= createWorkspaceEvents({
      boot: this.d.boot,
      changes: this.changes,
      branches: this.branches,
      sets: () =>
        this.threadIds()
          .flatMap((id) => this.changes?.listSets(id) ?? [])
          .map((s) => ({ setId: s.id, version: s.version ?? 0 })),
    }));
  }

  /** Rebuild and cleanup ops (owner devices only; hubd scopes the routes). Keys come from the wolf's effective env, never process.env. */
  ops(): WorkspaceOps {
    const o = this.d.opts.workspaceOps;
    return (this.wsOps ??= createWorkspaceOps({
      api: () => this.api(),
      ...(this.d.opts.den ? { den: this.d.opts.den } : {}),
      workspacesRoot: o?.workspacesRoot ?? join(this.d.opts.wolfHome ?? dirname(this.d.opts.configFile ?? "."), "workspaces"),
      ...(o?.storeDir ? { storeDir: o.storeDir } : {}),
      ...(o?.pnpmPath ? { pnpmPath: o.pnpmPath } : {}),
      ...(o?.validateOrigin ? { validateOrigin: o.validateOrigin } : {}),
      keyStore: (n) => this.d.opts.env?.[n],
      emit: (ev) => this.events().publish(ev),
    }));
  }

  workspacesRootDir(): string | undefined {
    return (
      this.d.opts.workspaceOps?.workspacesRoot ??
      (this.d.opts.wolfHome || this.d.opts.configFile ? join(this.d.opts.wolfHome ?? dirname(this.d.opts.configFile ?? "."), "workspaces") : undefined)
    );
  }

  /** Every workspace under the wolf's workspaces root (config, never ~), and their repo roots; rescanned in the background after 10 s. */
  ctxs(): ReturnType<typeof createContextCache> {
    return (this.ctxCache ??= createContextCache({
      scan: () => {
        const root = this.workspacesRootDir();
        const contexts = loadContexts(root, this.d.name);
        return { contexts, roots: contextRoots(contexts, root) };
      },
      onRefresh: () => this.nameCache.clear(),
    }));
  }

  contexts(): Map<string, WsContext> {
    return this.ctxs().contexts();
  }

  defaultContext(): WsContext | undefined {
    const ws = this.d.opts.workspace;
    return [...this.contexts().values()].find((c) => c.dir === ws || (ws && ws.startsWith(c.dir + "/")));
  }

  /** Watchers only for workspace roots the console is viewing (released after 10 idle minutes); never for merely discovered workspaces. */
  viewRoot(root: string | null): void {
    if (!root) return;
    try {
      this.viewedRoots ??= createViewedRoots({
        clock: {
          now: Date.now,
          setTimeout: (f, ms) => {
            const h = setTimeout(f, ms);
            h.unref?.();
            return h;
          },
          clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
        },
        max: maxActiveRoots(),
        startWatch: (r, onChange) =>
          workspace().createWatcher({
            root: r,
            isIgnored: workspace().createIgnore({ root: r }),
            onFlush: () => onChange(),
            budget: watcherBudget(maxActiveRoots()),
            log: (m) => console.warn(`[wolfd] ${m}`),
          }),
        onChange: (r) => {
          const pre = r.endsWith("/") ? r : r + "/";
          for (const d of [
            r,
            ...this.ctxs()
              .roots()
              .filter((x) => x.startsWith(pre)),
          ])
            this.branches?.invalidate(d);
        },
      });
      this.viewedRoots.touch(root);
    } catch {
      /* a tracker failure never blocks a request */
    }
  }

  api(): WorkspaceApiDeps {
    return {
      changes: this.changes,
      branches: this.branches,
      state: this.wsApiState,
      ownsThread: (id) => this.d.threads.has(id) || this.d.dormant().has(id),
      den: this.d.opts.den,
      roots: () => [...(this.d.opts.workspace ? [this.d.opts.workspace] : []), ...this.ctxs().roots(), ...this.branchOwners().map((o) => o.path)],
      contextOf: (root) => [...this.contexts().values()].find((c) => c.dir === root),
    };
  }

  /** Threads and sub-agents with their own worktree, for the branch index. A sub-agent sharing its parent's cwd has none. */
  branchOwners(): Owner[] {
    // The index asks on every tree(); loadThreads reads the den synchronously, so keep the answer for a moment.
    const at = Date.now();
    if (this.ownersCache && at - this.ownersCache.at < 2_000) return this.ownersCache.v;
    const v = this.buildBranchOwners();
    this.ownersCache = { at, v };
    return v;
  }

  buildBranchOwners(): Owner[] {
    const out: Owner[] = [];
    const saved = this.d.opts.den ? loadThreads(this.d.opts.den) : [];
    for (const s of saved) {
      if (!s.workspace?.path) continue;
      const t = this.d.threads.get(s.id);
      out.push({ path: s.workspace.path, threadId: s.id, kind: "thread", live: !s.closedReason && !s.archived && !t?.summary.closed });
    }
    for (const t of this.d.threads.values()) {
      if (t.summary.kind !== "subagent") continue;
      const rec = this.d.recordOf(t.summary.id);
      if (rec?.workspace?.path && !this.d.dormant().has(t.summary.id))
        out.push({ path: rec.workspace.path, threadId: t.summary.id, kind: "subagent", subagentId: rec.name, live: !t.summary.closed });
    }
    for (const rec of this.d.records()) {
      const dormant = this.d.dormant().get(rec.id);
      if (dormant && rec.workspace?.path)
        out.push({ path: rec.workspace.path, threadId: rec.id, kind: "subagent", subagentId: rec.name, live: !dormant.closed });
    }
    return out;
  }

  private threadIds(): string[] {
    return [...new Set([...this.d.threads.keys(), ...this.d.dormant().keys()])];
  }

  dropChangeSets(threadIds: string[]): void {
    for (const id of threadIds) {
      this.changeSets.delete(id);
      void this.changes?.closeThread(id).catch((e) => this.d.opts.onError?.(e));
    }
  }

  /** Forget a thread's change set and close it (a detached child: one it shared with its parent is the parent's to close). */
  releaseSet(id: string): void {
    const setId = this.changeSets.get(id);
    this.changeSets.delete(id);
    if (setId)
      void setId.then((sid) => {
        if (sid && this.changes?.getSet(sid)?.threadId === id) this.changes.closeSet(sid);
      });
  }

  /** A workspace was created or removed: the next lookup rescans. */
  invalidateContexts(): void {
    this.ctxCache?.invalidate();
  }

  releaseHook(): void {
    if (this.changeHook) clearChangeHook(this.changeHook);
  }

  close(): void {
    this.branches?.close();
    this.wsOps?.close();
    this.viewedRoots?.closeAll();
  }
}
