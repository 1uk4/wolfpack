// Maps GET /v1/loops and GET /v1/work/:id/loop/runs to the page's model. Pure: the one place the wire shape is read.
import type { LoopListItem, LoopRun } from "@wolfpack/protocol";
import type { LoopItem, Run } from "./loops-model";

export function mapRun(r: LoopRun): Run {
  return {
    runId: r.runId,
    wolf: r.wolf,
    status: r.status,
    ...(r.threadId ? { threadId: r.threadId } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    ...(r.startedAt ? { startedAt: r.startedAt } : {}),
    ...(r.endedAt ? { endedAt: r.endedAt } : {}),
    ...(r.dropsAt ? { dropsAt: r.dropsAt } : {}),
    ...(r.summary ? { summary: r.summary } : {}),
    ...(r.model ? { model: r.model } : {}),
    ...(r.fallbackFrom ? { fallbackFrom: r.fallbackFrom } : {}),
  };
}

/** The loop block's last finished run is only `{at, status, summary}`: it becomes a run that ended at `at`. Its id starts with "~", which no real run id does, so it never matches a loaded run. */
export function mapLoop(w: LoopListItem): LoopItem {
  const last = w.loop.lastRun;
  return {
    id: w.id,
    domain: w.domain,
    title: w.title,
    ...(w.wolf ? { assignee: w.wolf } : {}),
    prompt: w.prompt,
    ...(w.nextRunAt ? { scheduledFor: w.nextRunAt } : {}),
    durationMinutes: w.capMinutes,
    loop: {
      repeat: w.loop.repeat,
      whenBusy: w.loop.whenBusy,
      ifOffline: w.loop.ifOffline,
      enabled: w.loop.enabled,
      ...(w.loop.dropAfterMinutes !== undefined ? { dropAfterMinutes: w.loop.dropAfterMinutes } : {}),
      ...(w.loop.model ? { model: w.loop.model } : {}),
      ...(last ? { lastRun: { runId: `~last:${w.id}`, wolf: w.wolf ?? "", status: last.status, endedAt: last.at, summary: last.summary } } : {}),
    },
    ...(w.current ? { current: mapRun(w.current) } : {}),
    runs7d: w.runs7d,
  };
}
