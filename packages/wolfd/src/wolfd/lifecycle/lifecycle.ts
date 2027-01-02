/**
 * Boot and shutdown of one wolfd: attaching threads, listening on a port or a unix socket, and an ordered close.
 */
import type { CutOffChild } from "../children/child-recover.js";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type AnyThreadSummary } from "@wolfpack/protocol";
import { memory } from "../adapters/memory.js";
import { hub as hubPort } from "../adapters/hub.js";
import { prepareSocketPath } from "../socket.js";
import { ActivityTap } from "../activity/activity-tap.js";
import { workspace } from "../adapters/workspace.js";
import { ThreadRuntime } from "../threads/thread.js";
import type { Children } from "../children/children.js";
import { loadThreads, settingsOfSaved } from "../threads/threads.js";
import { type LagMonitor } from "@wolfpack/client/node";
import type { WolfServerOptions } from "./options.js";
import type { ThreadRegistry } from "../threads/thread-registry.js";
import type { FocusOps } from "../focus/focus-ops.js";
import type { SettingsOps } from "./settings-ops.js";
import type { LoopThreads } from "../loops/loop-thread.js";
import type { GraduationHost } from "../graduation/graduation-ops.js";
import type { MemoryHost } from "../memory/memory-ops.js";
import type { WorkspaceWiring } from "../workspace/workspace-wiring.js";
const { createLagMonitor } = hubPort();

import type { FocusStore } from "../ports/focus-store.js";

export interface LifecycleDeps {
  focusStore: FocusStore;
  name: string;
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  http: Server;
  tap: ActivityTap | undefined;
  registry: ThreadRegistry;
  focus: FocusOps;
  settings: SettingsOps;
  grad: GraduationHost;
  loops: LoopThreads;
  mem: MemoryHost;
  ws: WorkspaceWiring;
  homeId: string;
  subagents(): Children | undefined;
  /** Re-attach the persisted children. Called once, after every parent thread attached (see start()). */
  recoverChildren(): Promise<void>;
  cutOffChildren(parentThreadId: string): CutOffChild[];
  /** Raise the wolf message rows again, once the home thread is attached. */
  restoreRows(): void;
  /** Raise the hand-off rows again, once the feature threads are attached: an interrupted one is settled from its thread. */
  restoreHandoffs(): void;
  /** Stop the rows' timers. */
  closeRows(): void;
}

/** Boot and shutdown: attaching the threads, listening on a port or a unix socket, and closing everything in order. */
export class Lifecycle {
  private baseUrl = "";
  private socketPath: string | undefined;
  private closing = false;
  /** Started once listening succeeds (a failed start leaves nothing running); stopped in close(). */
  private lag: LagMonitor | undefined;

  constructor(private readonly d: LifecycleDeps) {}

  get url(): string {
    return this.baseUrl;
  }

  isClosing(): boolean {
    return this.closing;
  }

  lagMonitor(): LagMonitor {
    return (this.lag ??= createLagMonitor());
  }

  /** Attach every thread's watcher (home, then the persisted feature threads) and start pumping. Call before listen(). */
  async attach(): Promise<void> {
    const { den, conversations } = this.d.opts;
    // One registry load, errors reported once: the sweep reuses it and never reads (or moves aside) the file itself.
    const rows = den ? loadThreads(den, (e) => this.d.opts.onError?.(e)) : [];
    if (conversations) await this.d.loops.halt(rows, (id) => this.d.cutOffChildren(id));
    await this.d.registry.home.attach();
    this.d.restoreRows();
    this.d.settings.mirrorAutoShip(this.d.registry.home);
    // A store with history already has its home thread: createThread then answers 200, not 201.
    this.d.registry.setHomeCreated(this.d.registry.home.hadHistory);
    if (!den) return;
    // Snapshots of threads that are no longer live are leftovers of a crash or an old run.
    void workspace()
      .sweepChangeSnapshots(den, [this.d.homeId, ...rows.map((t) => t.id)])
      .catch((e) => this.d.opts.onError?.(e));
    if (!conversations) return this.d.restoreHandoffs();
    this.d.loops.recoverSaved(rows); // a restart ended every loop run in flight
    for (const saved of rows) {
      if (saved.kind === "loop") {
        if (Date.now() - Date.parse(saved.ownerRepliedAt ?? "") < 7 * 86_400_000) await this.d.loops.restore(saved.id);
        continue;
      }
      // One bad thread must not keep the wolf from starting: report it, leave it unregistered, carry on.
      try {
        const conv = await conversations.get(saved.conversationId);
        if (!conv) {
          this.d.opts.onError?.(new Error(`thread ${saved.id}: conversation ${saved.conversationId} is gone`));
          continue;
        }
        const summary: AnyThreadSummary = {
          id: saved.id,
          wolf: this.d.name,
          kind: "feature",
          title: saved.title,
          boundWorkItem: saved.workItemId,
          ...(saved.openerThreadId ? { openerThreadId: saved.openerThreadId } : {}),
          settings: settingsOfSaved(saved),
          ...(saved.archived ? { archived: true } : {}),
        };
        const t = this.d.registry.makeThread(summary, conv);
        this.d.settings.mirrorAutoShip(t);
        const check = saved.closedReason ? { reason: saved.closedReason } : await this.d.grad.checkClosed(saved.workItemId, saved.id);
        const reason = check.reason;
        if (reason) this.d.grad.markClosed(t, reason, false);
        this.d.tap?.restored(t.summary);
        if (!reason && !this.d.focusStore.get(saved.id)) {
          // Upgrade: a thread saved before focus files existed has no focus (the old binding file is no longer read). The feature's
          // domain is the middle part of `work-<domain>-<id>`, as the hub set it at create; no hub call at startup.
          const domain = /^work-([^-]+)-/.exec(saved.workItemId)?.[1];
          if (domain) this.d.focusStore.bindFeature(saved.id, { workId: saved.workItemId, domain });
        }
        try {
          await t.attach();
        } catch (e) {
          this.d.threads.delete(saved.id);
          await t.close().catch(() => {});
          throw e;
        }
        if (check.unanswered) this.d.grad.recheckLater(saved.id);
      } catch (e) {
        this.d.opts.onError?.(new Error(`thread ${saved.id} not attached: ${e instanceof Error ? e.message : String(e)}`));
      }
    }
    this.d.restoreHandoffs();
    // Children last, after every parent attached: before that a parent is unattached (its outbox must be kept, resuming.at is unreadable).
    // makeThread's watchShips already saw the manager: server.ts builds the manager before any thread is made.
    await this.d.recoverChildren();
  }

  async listen(port = 0): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.d.http.once("error", reject);
      this.d.http.listen(port, "127.0.0.1", () => resolve());
    });
    this.startBackground();
    this.baseUrl = `http://127.0.0.1:${(this.d.http.address() as AddressInfo).port}`;
    return this.baseUrl;
  }

  /** Listen on a unix socket (dir 0700; stale file removed, live or silent one refused). Returns `unix:<path>`. */
  async listenSocket(path: string): Promise<string> {
    await prepareSocketPath(path);
    await new Promise<void>((resolve, reject) => {
      this.d.http.once("error", reject);
      this.d.http.listen(path, () => resolve());
    });
    this.startBackground();
    this.socketPath = path;
    this.baseUrl = `unix:${path}`;
    return this.baseUrl;
  }

  private startBackground(): void {
    this.lagMonitor();
    this.d.grad.start();
    this.d.mem.startRetry();
  }

  async close(): Promise<void> {
    this.closing = true;
    this.d.registry.childSet?.flush();
    this.d.closeRows();
    this.d.ws.releaseHook();
    this.d.grad.stop();
    this.d.mem.stop();
    this.d.tap?.stop(); // queues wolf-offline
    void this.d.opts.activity?.stop().catch(() => {});
    this.lag?.stop();
    this.d.http.closeAllConnections();
    await new Promise<void>((resolve) => this.d.http.close(() => resolve()));
    if (this.socketPath) rmSync(this.socketPath, { force: true });
    const kids = this.d.subagents();
    kids?.close();
    await kids?.settled(); // (a finished child's worktree cleanup must not outlive wolfd: it would run against a repo the caller removes next)
    this.d.ws.close();
    try {
      for (const t of this.d.threads.values()) await t.close();
    } finally {
      this.d.registry.childSet?.close();
    }
    this.d.mem.dispose();
  }
}
