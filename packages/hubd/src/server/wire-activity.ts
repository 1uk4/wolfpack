/** Activity and event wiring: the activity bus/store/history/stats, the /v1/events bus, the deriver, and the work-ledger append hooks (moved verbatim out of createHubServer). */
import type { AsyncLocalStorage } from "node:async_hooks";
import type { EventActor } from "@wolfpack/protocol";
import { loadWorkState } from "@wolfpack/kb-store/client";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { createMemoryBus, guardBus } from "../services/activity/bus.js";
import { createActorPresence } from "../services/activity/actor-presence.js";
import { createActivityStats } from "../services/activity/stats.js";
import { createActivityStore } from "../services/activity/store.js";
import { createActivityHistory } from "../services/activity/history.js";
import { createActivityDeriver } from "../services/activity/derive.js";
import { createEventBus } from "../services/events/events.js";
import { etagOfItem } from "../services/work/work-reads.js";
import type { createWorkWriter } from "../services/work/work-writes.js";
import type { createRegistry } from "../services/registry/registry.js";
import type { HubOptions } from "../server.js";

export interface WireActivityDeps {
  roots: KbRoots;
  packId: string;
  writer: ReturnType<typeof createWorkWriter>;
  domainCache: Map<string, string>;
  writerActor: AsyncLocalStorage<{ actor?: EventActor }>;
  /** Late: the registry is built after this wiring (activity history reads it only at request time). */
  registry: () => ReturnType<typeof createRegistry>;
  onNeedsYouChanged: () => void;
}

export function wireActivity(opts: HubOptions, d: WireActivityDeps) {
  const { roots, packId, writer, domainCache, writerActor } = d;
  const activityBus = guardBus(opts.activityBus ?? createMemoryBus()); // every user of the bus (ingest, SSE attach) goes through the guard
  const actorPresence = createActorPresence({ now: opts.now });
  const activityStats = createActivityStats();
  const activityStore = createActivityStore({ dataDir: opts.dataDir, now: opts.now, recentMax: opts.activityRecentIds, tailRows: opts.activityTailRows });
  // A KB domain IS its workspace (pack.yaml `workspaces` keys are the declared domains, so domain id == workspace id): the workspace of a domain is itself when the pack still lists it.
  const activityHistory = createActivityHistory({
    roots,
    store: activityStore,
    workspaceOf: (domain) => ((d.registry().list("domains") as { name?: string }[]).some((d) => d.name === domain) ? domain : undefined),
    defaultLimit: opts.activityHistoryLimit,
    maxLimit: opts.activityHistoryMaxLimit,
  });
  /** A persisted activity record was newly appended: announce it (content-light) on /v1/events. */
  const activeThreads = new Set<string>();
  const recorded = (r: {
    id: string;
    verb: string;
    domain?: string;
    actor?: { threadId?: string; subagent?: string };
    target?: { kind: string; id: string };
  }): void => {
    bus.emitV1("activity.recorded", { recordId: r.id, verb: r.verb, ...(r.domain ? { workspace: r.domain } : {}) }, { kind: "system", id: "hub" }, r.domain);
    // A card was raised or settled (wolfd's activity tap posts these verbs): the needs-you list changed (decision 0072).
    if (r.verb === "needs-you" || r.verb === "answered") bus.emitV1("needs-you.changed", {}, { kind: "system", id: "hub" });
    // A subagent was spawned or finished: its parent thread's child list changed (the target is the parent, the actor the child).
    if ((r.verb === "subagent-spawned" || r.verb === "subagent-finished" || r.verb === "subagent-resumed") && r.target?.kind === "thread") {
      const childId = r.actor?.threadId ?? r.actor?.subagent;
      if (childId)
        bus.emitV1(
          "thread.child-updated",
          { threadId: r.target.id, childId, change: r.verb === "subagent-finished" ? "finished" : "spawned" },
          { kind: "system", id: "hub" },
          r.domain,
        );
    }
  };
  /** Thread activity (a turn started or ended, a card raised or settled, a bind change): consoles refetch what shows it. Heartbeats are not changes: only the first thread-active of a run counts. */
  const threadActivity = (ev: { verb: string; actor: { wolf?: string; threadId?: string } }): void => {
    const tid = ev.actor.threadId;
    const wolf = ev.actor.wolf;
    if (!tid || !wolf) return;
    const key = `${wolf}/${tid}`;
    if (ev.verb === "thread-active") {
      if (activeThreads.has(key)) return;
      activeThreads.add(key);
    } else if (["thread-idle", "needs-you", "answered", "bound", "unbound", "subagent-spawned", "subagent-finished", "subagent-resumed"].includes(ev.verb))
      activeThreads.delete(key);
    else return;
    bus.emitV1("thread.changed", { wolf, threadId: tid, kind: "status" }, { kind: "system", id: "hub" });
  };
  const derive = createActivityDeriver({
    bus: activityBus,
    presence: actorPresence,
    pack: packId,
    now: opts.now,
    domainOf: (id) => domainCache.get(id),
    stats: activityStats,
    store: activityStore,
    onRecorded: recorded,
  });
  const bus = createEventBus({
    bufferSize: opts.eventBufferSize,
    graphCoalesceMs: opts.graphEventCoalesceMs,
    threadChangedCoalesceMs: opts.threadChangedCoalesceMs,
    maxStreams: opts.maxEventStreams,
    onNeedsYouChanged: d.onNeedsYouChanged,
    // F7-7 typed work events: the item's revision after the write, the stage before the first write, and the token that caused it.
    workInfo: (ids) => {
      const out = new Map<string, { revision: string; stage: string }>();
      try {
        const all = loadWorkState(roots);
        for (const id of ids) {
          const item = all.get(id as never);
          if (item) out.set(id, { revision: String(etagOfItem(roots, item).revision), stage: String(item.stage) });
        }
      } catch (e) {
        console.error("hubd: revision lookup for events failed:", e);
      }
      return out;
    },
    initialStages: (() => {
      try {
        return new Map([...loadWorkState(roots)].map(([id, it]) => [id as string, String(it.stage)] as const));
      } catch {
        return new Map<string, string>();
      }
    })(),
    actorNow: () => writerActor.getStore()?.actor,
    domainOf: (ids) => {
      const out = new Map<string, string>();
      const miss = ids.filter((id) => !domainCache.has(id));
      if (miss.length > 0) {
        // Cache miss: one fold (inside the write queue) fills the cache for every item, so later batches hit.
        try {
          for (const [id, item] of loadWorkState(roots)) if (typeof item.domain === "string") domainCache.set(id as string, item.domain);
        } catch (e) {
          console.error("hubd: domain lookup for events failed:", e);
        }
      }
      for (const id of ids) {
        const d = domainCache.get(id);
        if (d) out.set(id, d);
      }
      return out;
    },
  });
  const workRev = { n: 0 }; // bumped on every landed work write; part of the KB graph cache key
  writer.onAppended(() => {
    workRev.n++;
  });
  writer.onAppended(({ events }) => {
    // `work.created` is the only ledger event that carries a domain; seed the cache from it so the fold is rarely needed.
    for (const e of events) if (typeof e.domain === "string") domainCache.set(e.id, e.domain);
    try {
      bus.workAppended(events);
      bus.graphChanged(["work-item"]); // after the typed work.* frames (they keep their ids); the graph's work nodes changed, coalesced per kind
    } finally {
      for (const e of events) if (e.type === "work.deleted") domainCache.delete(e.id); // after emit: the event still reports its domain
    }
  });
  writer.onAppended((b) => derive.onLedger(b)); // activity events: after the write landed, never throws
  writer.onAppendFailed(() => bus.broadcastResync());
  return { activityBus, actorPresence, activityStats, activityStore, activityHistory, derive, bus, workRev, recorded, threadActivity };
}
