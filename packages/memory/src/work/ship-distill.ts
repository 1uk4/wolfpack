/**
 * Ship distill: when a task ships, one model call turns its log (the task's `## Record`) into at most 5 lines
 * of its feature's Record, exactly once.
 *
 * The once-only marker is carried by the lines' ids: the lines of the LAST group carry `distilled:<taskId>` (every
 * line also has a stable `distilled:<taskId>:<kind>:<n>`), so the marker means every group landed; it shows
 * up in the stored `<!-- src:… -->` comment. The hub dedupes a line whose ids are all present, so a racing second
 * ship adds nothing, and the check below (an id in the feature Record) stops a later ship before any model call.
 * (A literal `<!-- distilled:… -->` cannot be sent: the hub refuses comment markers in line text.)
 * When the model returns nothing, a single marker line is written so the task is not retried forever.
 *
 * Only a bounded slice of the feature goes to the model: Outcomes one-liners, Record headings, last 6 bullets.
 * Never throws: a failure is `{ok:false, reason}`.
 */
import { isCompleteStage, kindOfRole, roleOfWorkKind } from "@wolfpack/kb-core";
import { z } from "zod";
import { WORK_DISTILL_SYSTEM, buildWorkDistillPrompt, parseWorkDistillOutput, type Engine } from "@wolfpack/engine";
import { extractRecord, RECORD_HEADING, type WorkRecordStore, type RecordAppendLine, type RecordLineKind } from "../work-log/work-record.js";
import { appendCompacting } from "./compact.js";
import { outcomesText } from "./rollup.js";

export type ShipDistillResult =
  | { ok: true; status: "distilled" | "marker-only" | "already" | "skipped"; lines: number }
  /** `permanent`: the hub refused the write, so another try would only spend a model call. */
  | { ok: false; reason: string; permanent?: true };

const distilledId = (taskId: string): string => `distilled:${taskId}`;

const MAX_TEXT = 240;

/** The model's group heading → the protocol's line kind (the hub accepts only these four). */
const GROUP_LINE_KIND: Record<string, RecordLineKind> = { Decisions: "decision", Changes: "change", Findings: "finding", "Problems & fixes": "problem" };
const kindOfGroup = (group: string): RecordLineKind => GROUP_LINE_KIND[group] ?? "change";

const recordLines = (body: string): string[] =>
  (extractRecord(body) ?? "")
    .slice(RECORD_HEADING.length)
    .split("\n")
    .map((l) => l.replace(/<!--.*?-->/g, "").trim())
    .filter(Boolean);

type DistillOpts = {
  store: WorkRecordStore;
  engine: Pick<Engine, "call">;
  taskId: string;
  /** Plain label for the lines' source (the acting wolf). */
  src: string;
  now?: () => Date;
};

const running = new Map<string, Promise<ShipDistillResult>>();

/** One distill per task at a time: a second caller (retry, sweep, final pass) gets the running one's result. */
export function distillTaskToFeature(opts: DistillOpts): Promise<ShipDistillResult> {
  let run = running.get(opts.taskId);
  if (!run) {
    run = distillOnce(opts).finally(() => running.delete(opts.taskId));
    running.set(opts.taskId, run);
  }
  return run;
}

async function distillOnce(opts: DistillOpts): Promise<ShipDistillResult> {
  const { store, engine, taskId } = opts;
  try {
    const task = await store.get(taskId);
    if (!task || !task.partOf) return { ok: true, status: "skipped", lines: 0 };
    const log = recordLines(task.body)
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2));
    if (!log.length) return { ok: true, status: "skipped", lines: 0 };
    const feature = await store.get(task.partOf);
    if (!feature || roleOfWorkKind(String(feature.kind)) !== "deliverable" || feature.container) return { ok: true, status: "skipped", lines: 0 };

    const marker = distilledId(taskId);
    const rec = extractRecord(feature.body) ?? "";
    const esc = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`src:[^>]*${esc}(?=[,\\s])`).test(rec)) {
      return { ok: true, status: "already", lines: 0 };
    }

    const recLines = recordLines(feature.body);
    const prompt = buildWorkDistillPrompt({
      taskId,
      title: task.title,
      log,
      outcomes: outcomesText(feature.body)
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      recordHeadings: recLines.filter((l) => l.startsWith("### ")).map((l) => l.slice(4)),
      recordBullets: recLines
        .filter((l) => l.startsWith("- "))
        .map((l) => l.slice(2))
        .slice(-6),
    });
    const raw = await engine.call("workDistill", z.object({ lines: z.array(z.unknown()) }), { system: WORK_DISTILL_SYSTEM, prompt });
    // A redo after a partial write: a group that landed is not written again (the model may word or count it differently).
    const lines = parseWorkDistillOutput(JSON.stringify(raw)).filter((l) => !new RegExp(`src:[^>]*${esc}:${kindOfGroup(l.group)}:`).test(rec));

    const at = (opts.now?.() ?? new Date()).toISOString();
    if (!lines.length) {
      const r = await appendCompacting({
        store,
        engine,
        id: feature.id,
        kind: feature.kind,
        src: opts.src,
        group: "Changes",
        lines: [
          { at, src: opts.src, kind: "change", text: `${taskId}: ${rec.includes(`${marker}:`) ? "notes complete" : "nothing durable to add"}`, ids: [marker] },
        ],
      });
      return r.ok ? { ok: true, status: "marker-only", lines: 0 } : appendFailed(r.code);
    }
    // One append per group (the hub places a call's lines under one heading). Each line has a stable per-group id
    // (`distilled:<task>:<kind>:<n>`), so a retry after a partial failure is deduped by the hub. The completion marker
    // `distilled:<task>` goes only on the LAST group's lines, so "already" means every group was written.
    const groups = [...new Set(lines.map((l) => l.group))];
    for (const [gi, group] of groups.entries()) {
      const last = gi === groups.length - 1;
      const kind = kindOfGroup(group);
      const batch: RecordAppendLine[] = lines
        .filter((l) => l.group === group)
        .map((l, i) => ({ at, src: opts.src, kind, text: l.text.slice(0, MAX_TEXT), ids: [`${marker}:${kind}:${i + 1}`, ...(last ? [marker] : [])] }));
      const r = await appendCompacting({ store, engine, id: feature.id, kind: feature.kind, src: opts.src, group, lines: batch });
      if (!r.ok) return appendFailed(r.code);
    }
    return { ok: true, status: "distilled", lines: lines.length };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

const appendFailed = (code: string): ShipDistillResult => ({
  ok: false,
  reason: `append failed: ${code}`,
  ...(code === "archived" || code === "forbidden" ? { permanent: true } : {}),
});

/** The part of the Work client the sweep reads: list calls only (bodies come from the store). */
export interface SweepClient {
  query(q: {
    kind?: string;
    partOf?: string;
    assignee?: string;
  }): Promise<Array<{ id: string; kind?: string; stage?: string; updated?: string; partOf?: string | null; assignee?: string }>>;
}

/** Task bodies read per sweep of all features, skipped (empty Record) ones included: bounds hub reads when many old tasks have no log. */
const MAX_SWEEP_READS = 20;

/**
 * Catch-up for tasks that shipped or were archived before the distill existed (or while the model was down):
 * distil those whose feature Record lacks `distilled:<taskId>`, newest first, at most `limit` (default 3) model
 * attempts per run. With `featureId`, all of that feature's tasks; without, only those assigned to `src` (wolves share a hub).
 * Hub reads: one `query` for the tasks, one `get` per feature that has candidates, and one `get` per candidate tried
 * (at most 20 without `featureId`). A task with no Record lines costs no call or limit and is never marked (hence newest
 * first; its feature's final pass reads all). `pace` is awaited between two model attempts. `signal` ends the run
 * between two tasks. `since` (ISO): tasks last updated before it are left alone. `retry`: the hub or the model failed.
 * Never throws.
 */
export async function sweepPendingDistills(opts: {
  client: SweepClient;
  store: WorkRecordStore;
  engine: Pick<Engine, "call">;
  featureId?: string;
  src: string;
  limit?: number;
  now?: () => Date;
  since?: string;
  signal?: AbortSignal;
  pace?: () => Promise<unknown>;
}): Promise<{ distilled: string[]; failed: string[]; retry?: true }> {
  const out: { distilled: string[]; failed: string[]; retry?: true } = { distilled: [], failed: [] };
  try {
    const { featureId, since, src } = opts;
    const limit = opts.limit ?? 3;
    const tasks = await opts.client.query(featureId ? { partOf: featureId } : { assignee: src });
    const byFeature = new Map<string, typeof tasks>();
    for (const k of tasks) {
      const fid = featureId ?? (k.assignee === src ? k.partOf : undefined);
      if (!fid || roleOfWorkKind(k.kind ?? kindOfRole("unit")) !== "unit" || !isCompleteStage(k.stage ?? "")) continue;
      if (since && k.updated && k.updated < since) continue;
      byFeature.set(fid, [...(byFeature.get(fid) ?? []), k]);
    }
    const candidates: Array<{ id: string; updated: string }> = [];
    for (const [fid, kids] of byFeature) {
      const rec = extractRecord((await opts.store.get(fid))?.body ?? "") ?? "";
      for (const k of kids) {
        const esc = distilledId(k.id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (!new RegExp(`src:[^>]*${esc}(?=[,\\s])`).test(rec)) candidates.push({ id: k.id, updated: k.updated ?? "" });
      }
    }
    candidates.sort((a, b) => b.updated.localeCompare(a.updated));
    const maxReads = opts.featureId ? candidates.length : MAX_SWEEP_READS;
    let attempts = 0;
    let reads = 0;
    let spent = false;
    for (const c of candidates) {
      if (attempts >= limit || reads >= maxReads) break;
      if (spent) await opts.pace?.();
      if (opts.signal?.aborted) break;
      reads++;
      const r = await distillTaskToFeature({ store: opts.store, engine: opts.engine, taskId: c.id, src, now: opts.now });
      spent = !r.ok || r.status === "distilled" || r.status === "marker-only";
      if (!spent) continue;
      attempts++;
      if (r.ok) out.distilled.push(c.id);
      else {
        out.failed.push(c.id);
        if (!r.permanent) out.retry = true;
      }
    }
  } catch (err) {
    out.retry = true;
    console.warn("[ship-distill] sweep failed:", err instanceof Error ? err.message : String(err));
  }
  return out;
}
