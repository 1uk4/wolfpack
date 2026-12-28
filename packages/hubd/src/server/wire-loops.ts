/** Wiring of the loop scheduler (work-wolfpack-lTlf2Is): the hub's work state, command channel and event bus behind the scheduler's seams. */
import { join } from "node:path";
import type { WorkItem } from "@wolfpack/kb-core/work";
import { loadWorkState, recordLoopRun } from "@wolfpack/kb-store/client";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Actor, LoopRun, LoopRunReply } from "@wolfpack/protocol";
import type { LoopAttentionStore } from "../ports/loop-attention.js";
import { createLoopRunStore } from "../ports/loop-runs.js";
import { packTimezone } from "../ports/pack-file.js";
import { createLoopScheduler, type DispatchOutcome, type LoopItem } from "../services/loops/loop-scheduler.js";
import { applyOps } from "../services/work/work-writes.js";
import type { CommandHub } from "../services/commands/commands.js";
import type { createEventBus } from "../services/events/events.js";
import type { HubOptions } from "../server.js";
import { SYSTEM_ACTOR } from "./actor.js";

export interface WireLoopsDeps {
  roots: KbRoots;
  bus: ReturnType<typeof createEventBus>;
  writeWork: <T>(actor: Actor, fn: () => T) => Promise<T>;
  wolves: () => { name: string; host?: string }[];
  commandHub: () => CommandHub;
  attention: LoopAttentionStore;
}

export function wireLoops(opts: HubOptions, d: WireLoopsDeps) {
  const toItem = (it: WorkItem | undefined): LoopItem | undefined =>
    it?.loop
      ? {
          id: it.id,
          domain: String(it.domain),
          assignee: it.assignee ?? null,
          scheduledFor: it.scheduledFor ?? undefined,
          durationMinutes: it.durationMinutes ?? undefined,
          loop: it.loop,
        }
      : undefined;
  const dispatch = async (item: LoopItem, run: { runId: string }): Promise<DispatchOutcome> => {
    const wolf = item.assignee;
    const host = d.wolves().find((w) => w.name === wolf)?.host;
    if (!wolf || !host) return { kind: "offline" };
    const out = await d.commandHub().run(host, {
      kind: "loop.run",
      args: { workId: item.id, runId: run.runId, wolf, whenBusy: item.loop.whenBusy },
    });
    if (out.body.ok) {
      const r = out.body.data as LoopRunReply | undefined;
      if (r?.status === "started") return { kind: "started", threadId: r.threadId, model: r.model, fallbackFrom: r.fallbackFrom };
      if (r?.status === "busy" || r?.status === "already_running") return { kind: r.status };
      return { kind: "unavailable", reason: r?.status === "unavailable" ? r.reason : "unexpected answer" };
    }
    if (out.body.code === "not_sent_offline" || out.body.code === "not_sent_unsupported") return { kind: "offline" };
    if (out.body.code === "timeout") return { kind: "timeout" };
    return { kind: "unavailable", reason: out.body.message ?? "refused" };
  };
  const log = (m: string): void => console.log(m); // the scheduler's default sink, passed to it below too
  const tzWarned = { done: false };
  const store = createLoopRunStore(join(opts.dataDir, "loops"));
  const timezone = () => packTimezone(opts.dataDir, undefined, tzWarned);
  const clock = (iso: string, tz: string): string =>
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(new Date(iso));
  const onFinished = async (item: LoopItem, run: LoopRun, extra?: { needsYou?: string }): Promise<void> => {
    const tz = packTimezone(opts.dataDir, undefined, tzWarned);
    const at = run.endedAt ?? new Date((opts.now ?? Date.now)()).toISOString();
    const mins = run.startedAt && run.endedAt ? Math.max(0, Math.round((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 60_000)) : undefined;
    const text =
      run.status === "skipped"
        ? `skipped · ${clock(at, tz)} · ${run.reason ?? "busy"}`
        : `${run.status} · ${clock(run.startedAt ?? at, tz)}${mins !== undefined ? ` · ${mins}m` : ""} · ${run.summary ?? ""}`;
    await d.writeWork(SYSTEM_ACTOR, () => {
      applyOps(d.roots, item.id, [
        {
          op: "recordAppend",
          lines: [{ at, src: "loops", kind: "loop-run", text: text.replace(/\s+/g, " ").trim(), ids: run.threadId ? [run.threadId] : [] }],
        },
      ]);
    });
    // A run with a NEEDS-YOU line replaces the entry; only a clean ok run clears it; failed and skipped runs leave it alone.
    try {
      if (extra?.needsYou) {
        await d.attention.raise(item.id, { runId: run.runId, text: extra.needsYou, at });
        d.bus.emitV1("needs-you.changed", {}, { kind: "system", id: "hub" });
      } else if (run.status === "ok" && (await d.attention.clear(item.id))) d.bus.emitV1("needs-you.changed", {}, { kind: "system", id: "hub" });
    } catch (e) {
      log(`hubd: loops: ${item.id}: needs-you update failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const scheduler = createLoopScheduler({
    onFinished,
    log,
    now: () => (opts.now ?? Date.now)(),
    listLoopItems: () => [...loadWorkState(d.roots).values()].map(toItem).filter((i): i is LoopItem => i !== undefined),
    readItem: (id) => toItem(loadWorkState(d.roots).get(id as never)),
    recordLoopRun: (id, patch) => d.writeWork(SYSTEM_ACTOR, () => void recordLoopRun(d.roots, id, patch)),
    note: (item, text) =>
      d.writeWork(SYSTEM_ACTOR, () => {
        applyOps(d.roots, item.id, [
          { op: "recordAppend", lines: [{ at: new Date((opts.now ?? Date.now)()).toISOString(), src: "loops", kind: "note", text, ids: [] }] },
        ]);
      }),
    disable: (item) =>
      d.writeWork(SYSTEM_ACTOR, () => {
        // Against the current loop, not the tick's snapshot: a concurrent owner edit stays. setLoop keeps lastRun.
        const cur = loadWorkState(d.roots).get(item.id as never)?.loop;
        if (cur?.enabled) applyOps(d.roots, item.id, [{ op: "loop", loop: { ...cur, enabled: false } }]);
      }),
    dispatch,
    timezone,
    store,
    emit: (type, item, run) => d.bus.emitV1(type, { workId: item.id, run }, { kind: "system", id: "hub" }, item.domain),
    tickMs: opts.loopTickMs,
  });
  return { scheduler, store, timezone };
}
