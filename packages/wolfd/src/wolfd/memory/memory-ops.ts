/**
 * The wolf's memory side: event bus and SSE stream, consolidation flags, extension actions, read inputs and the pending-save retry.
 */
import { type IncomingMessage, type ServerResponse } from "node:http";
import { type LastPromote, type LastConsolidate } from "@wolfpack/protocol";
import { memoryActionsFor, type MemoryActions } from "../../memory/actions.js";
import { memory } from "../adapters/memory.js";
import { disposeMemoryEvents, memoryEventsFor, type MemoryEventBus } from "../../memory/events.js";
import { memoryActivityListener, startMemoryObserveBeat } from "../activity/activity-memory.js";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { startPendingRetry } from "../threads/pending-retry.js";
import { DEFAULT_CONSOLIDATION } from "@wolfpack/engine";
import { HttpError } from "../http-error.js";
import type { WolfServerOptions } from "../lifecycle/options.js";
import { STREAM_KEEPALIVE_MS, STREAM_MAX_BUFFER } from "../activity/wolf-events.js";
const { getPoolStats, readPool } = memory();

export interface MemoryHostDeps {
  name: string;
  opts: WolfServerOptions;
}

/** The wolf's memory: its event bus and live stream, the manual-consolidation flags, and the actions the memory routes call. */
export class MemoryHost {
  private readonly bus?: MemoryEventBus;
  /** The manual consolidation in flight, and how the last one ended (in memory: gone after a restart). */
  private inFlight: { jobId: string } | null = null;
  private last: LastConsolidate | null = null;
  private unsubActivity: (() => void) | undefined;
  private stopPendingRetry: (() => void) | undefined;

  constructor(private readonly d: MemoryHostDeps) {
    const opts = d.opts;
    if (opts.den) this.bus = memoryEventsFor(opts.den, opts.name);
    if (opts.den && opts.activity && this.bus) {
      const den = opts.den;
      const mem = {
        wolf: opts.name,
        poolTokens: async () => (await getPoolStats(den)).tokens,
        capacity: opts.memoryConfig?.consolidation.threshold ?? DEFAULT_CONSOLIDATION.threshold,
      };
      const unsubBus = this.bus.subscribe(memoryActivityListener(opts.activity, mem));
      // Report the pool size at startup and every few minutes, so the console has a bar for a wolf that is quiet.
      const stopBeat = startMemoryObserveBeat(opts.activity, mem);
      this.unsubActivity = () => {
        unsubBus();
        stopBeat();
      };
    }
  }

  actionsFor(): MemoryActions | undefined {
    return this.d.opts.den ? memoryActionsFor(this.d.opts.den) : undefined;
  }
  consolidating(): { jobId: string } | null {
    return this.inFlight;
  }
  setConsolidating(v: { jobId: string } | null): void {
    this.inFlight = v;
  }
  lastConsolidate(): LastConsolidate | null {
    return this.last;
  }
  setLastConsolidate(v: LastConsolidate | null): void {
    this.last = v;
  }
  emit(ev: Parameters<MemoryEventBus["emit"]>[0]): void {
    this.bus?.emit(ev);
  }

  stop(): void {
    this.stopPendingRetry?.();
    this.unsubActivity?.();
  }

  dispose(): void {
    if (this.d.opts.den) disposeMemoryEvents(this.d.opts.den);
  }

  /**
   * The KB roots for a KB route. The graph and entry routes are read-only and served by any wolf with KB roots (a
   * non-librarian reads its hub-synced mirror); a wolf without them (no KB_BASE / KB_OPS) answers `kb_unavailable` (409).
   * The pipeline route additionally requires the librarian (checked at the route).
   */
  kbRoots(): KbRoots {
    if (!this.d.opts.kbRoots) throw new HttpError("kb_unavailable", "this wolf has no KB roots (KB_BASE and KB_OPS)");
    return this.d.opts.kbRoots;
  }

  /** How the last promote on this den ended (the bus keeps it; in memory only, so null after a restart). */
  lastPromote(): LastPromote | null {
    const ev = this.bus?.lastPromoteEvent?.();
    if (ev?.type === "promote_finished")
      return { jobId: ev.jobId, at: ev.timestamp, result: "finished", consolidated: ev.consolidated, contributions: ev.contributions };
    if (ev?.type === "promote_failed") return { jobId: ev.jobId, at: ev.timestamp, result: "failed", message: ev.message };
    return null;
  }

  planContext() {
    const c = this.d.opts.memoryConfig?.consolidation;
    return {
      wolf: this.d.name,
      ...(c ? { running: { threshold: c.threshold, poolTarget: c.poolTarget, trigger: c.trigger } } : {}),
      ...(this.d.opts.wolfHome ? { wolfHome: this.d.opts.wolfHome } : {}),
      ...(this.d.opts.env ? { env: this.d.opts.env } : {}),
      ...(this.d.opts.modelTable ? { modelTable: this.d.opts.modelTable } : {}),
    };
  }

  readInput() {
    return {
      den: this.d.opts.den,
      extensionInstalled: this.d.opts.memoryExtension,
      running: this.d.opts.den ? memoryActionsFor(this.d.opts.den) !== undefined : false,
      config: this.d.opts.memoryConfig ?? {
        sandbox: false,
        consolidation: {
          threshold: DEFAULT_CONSOLIDATION.threshold,
          poolTarget: DEFAULT_CONSOLIDATION.poolTarget,
          trigger: DEFAULT_CONSOLIDATION.trigger,
          interval: DEFAULT_CONSOLIDATION.interval,
        },
      },
    };
  }

  /** The memory extension's actions for this wolf; `memory_unavailable` when memory is inert or not loaded. */
  actions(): MemoryActions {
    const actions = this.d.opts.den ? memoryActionsFor(this.d.opts.den) : undefined;
    if (!actions) {
      const why =
        this.d.opts.memoryExtension === false
          ? "memory is off: the memory extension is not loaded (add `memory` to extensions in wolf.yaml)"
          : this.d.opts.memoryExtension === true
            ? "memory is inert: the extension is loaded but gated off (set `sandbox` or `memory.live` in wolf.yaml)"
            : "memory is inert or not loaded on this wolf";
      throw new HttpError("memory_unavailable", why);
    }
    return actions;
  }

  /** Live MemoryEvents of this wolf: no replay, no ids, no [DONE]; open until the client goes (or the server closes). */
  stream(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    const unsubscribe = this.bus?.subscribe((ev) => {
      // A client that stopped reading must not grow our memory: drop it.
      if (res.writableLength > STREAM_MAX_BUFFER) return void res.destroy();
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    });
    res.write(": connected\n\n"); // flushes headers; once the client has them it is subscribed
    const ka = setInterval(() => res.write(": ka\n\n"), STREAM_KEEPALIVE_MS);
    ka.unref();
    const gone = () => {
      clearInterval(ka);
      unsubscribe?.();
    };
    req.on("close", gone);
    res.on("close", gone);
  }

  /** Retry stuck work saves on a timer and drop the ones that can never clear (see pending-retry.ts). */
  startRetry(): void {
    const den = this.d.opts.den;
    if (!den || this.stopPendingRetry) return;
    const work = this.d.opts.work ?? {};
    const t = startPendingRetry({
      den,
      readLive: async () => memory().pooledKeys(await readPool(den)),
      isArchived: async (key) => {
        const r = await memory().fetchWorkItem(key, work);
        if (r.kind === "error" || r.kind === "unconfigured") throw new Error("work api unavailable");
        return r.kind === "ok" && r.item.archived === true;
      },
      retry: async () => {
        const a = memoryActionsFor(den);
        if (a) await a.consolidate();
      },
      isBusy: () => memoryActionsFor(den)?.isBusy() ?? true,
      log: (l) => console.error(`[wolfd] ${l}`),
    });
    this.stopPendingRetry = () => t.stop();
  }
}
