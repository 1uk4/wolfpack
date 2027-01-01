/**
 * Final pass: when an item graduates (any kind), one model call (workTidy) tidies its Record, exactly once. The tidy itself is `tidyRecord` (record-tidy.ts), a pure function the hub reuses.
 *
 * Once-only marker: the id `final-pass:<featureId>` sits in the `<!-- src:… -->` ids of one Record line. A feature
 * that carries it is skipped before any model call. Each new line's ids are the union of the ids of the input
 * lines it cites (so `distilled:*` markers survive); a `distilled:` id nobody cited goes onto the first kept line
 * of its group, as in compaction.
 *
 * The Record is re-read before writing; if it changed meanwhile nothing is written (`{ok:false, reason:"changed"}`).
 * When the model fails, returns nothing usable, or the answer is not shorter, only a marker line is appended so
 * the pass is not retried. Never throws.
 */
import type { Engine } from "@wolfpack/engine";
import { WorkApiError, type WorkRecordStore } from "../work-log/work-record.js";
import { finalPassId, tidyRecord } from "./record-tidy.js";
import { clip } from "@wolfpack/work";
import { appendCompacting } from "./compact.js";
import { sweepPendingDistills, type SweepClient } from "./ship-distill.js";

export type FinalPassResult =
  | { ok: true; status: "tidied" | "marker-only" | "already" | "skipped"; before: number; after: number }
  | { ok: false; reason: string };

type PassOpts = {
  store: WorkRecordStore;
  engine: Pick<Engine, "call">;
  featureId: string;
  /** Plain label for the lines' source (the acting wolf). */
  src: string;
  now?: () => Date;
};

/** A write refused with 412 precondition_failed (the Record changed after the re-read) is retried once on the fresh Record; a second one is `{ok:false, reason:"conflict"}`. */
export async function finalFeaturePass(opts: PassOpts): Promise<FinalPassResult> {
  const first = await finalPassOnce(opts);
  if (first !== "conflict") return first;
  const second = await finalPassOnce(opts);
  if (second !== "conflict") return second;
  console.warn(`finalFeaturePass: ${opts.featureId}: Record changed under two final-pass writes; left as is`);
  return { ok: false, reason: "conflict" };
}

async function finalPassOnce(opts: PassOpts): Promise<FinalPassResult | "conflict"> {
  const { store, engine, featureId } = opts;
  try {
    const feature = await store.get(featureId);
    if (!feature) return { ok: true, status: "skipped", before: 0, after: 0 };
    const snapshot = feature.body; // stores may hand back the live object
    const at = (opts.now?.() ?? new Date()).toISOString();
    const markerOnly = async (before: number): Promise<FinalPassResult> => {
      // On log_full, compact first (appendCompacting), so the pass is marked and does not re-run its model call on every graduation.
      const r = await appendCompacting({
        store,
        engine,
        id: featureId,
        kind: feature.kind,
        src: opts.src,
        group: "Changes",
        lines: [{ at, src: opts.src, kind: "change", text: "final pass: nothing to tidy", ids: [finalPassId(featureId)] }],
      });
      return r.ok
        ? { ok: true, status: "marker-only", before, after: before }
        : { ok: false, reason: `append failed: ${r.code === "log_full" ? r.code : `${r.code}${r.message ? `: ${clip(r.message)}` : ""}`}` };
    };
    const t = await tidyRecord({ itemId: featureId, title: feature.title, body: snapshot, engine, src: opts.src, now: () => new Date(at) });
    if (t.status === "skipped" || t.status === "already") return { ok: true, status: t.status, before: 0, after: 0 };

    // Re-read: anything written while the model ran wins; write nothing.
    const again = await store.get(featureId);
    if (!again || again.body !== snapshot) return { ok: false, reason: "changed" };
    if (t.status !== "tidied") return markerOnly(t.status === "unchanged" ? t.before : 0);
    // Compare-and-set on the re-read's etag: an append landing after it makes the hub answer 409 (the caller retries once).
    await store.setRecord(featureId, t.record, again.etag ? { ifMatch: again.etag } : {});
    return { ok: true, status: "tidied", before: t.before, after: t.after };
  } catch (err) {
    if (err instanceof WorkApiError && err.status === 412 && err.code === "precondition_failed") return "conflict";
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** The hook both runtimes call: distil every shipped task of the feature that is still pending, then run the pass. Never throws. */
export async function runFinalPass(opts: {
  client: SweepClient;
  store: WorkRecordStore;
  engine: Pick<Engine, "call">;
  featureId: string;
  src: string;
  /** Ends the catch-up between two tasks; the Record is then left untidied for the next pass. */
  signal?: AbortSignal;
}): Promise<FinalPassResult> {
  const { client, store, engine, featureId, src, signal } = opts;
  await sweepPendingDistills({ client, store, engine, featureId, src, signal, limit: 20 });
  if (signal?.aborted) return { ok: false, reason: "aborted" };
  return finalFeaturePass(opts);
}
