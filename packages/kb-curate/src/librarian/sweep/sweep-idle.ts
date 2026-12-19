// split from sweep.ts: pure move of the backlog and idle-tick closures to top-level functions (ctx and writer passed in).
import { join } from "node:path";
import { type EntryVector } from "../tree/route.js";
import { settleBacklog } from "./sweep-backlog.js";
import { engineNamer } from "../rebuild/rebuild.js";
import { enginePartitioner, fileSplitCache } from "../tree/llm-split.js";
import { placeUnplaced } from "./sweep-unplaced.js";
import { stripSectionLines } from "./sweep-strip.js";
import { readSections, reconcileEntryIds } from "@wolfpack/kb-store/store";
import { classifyError } from "../state/backoff.js";
import {
  type Section } from "@wolfpack/kb-core/knowledge";

import { SweepContext, SweepResult, cleanError } from "./sweep-types.js";
import { SweepWriter } from "./sweep-writer.js";
import { emptyResult } from "./sweep-types.js";

  // Backlog step (sweep-backlog.ts): split ONE oversized section per tick. A settled KB costs a few stat() calls.
  // `own` = the caller's in-memory tree and extra vectors (the placement path); the idle path reads them itself.
export async function backlogStep(ctx: SweepContext, w: SweepWriter, own?: { sections: Section[]; vectors: EntryVector[]; extra: EntryVector[]; landings: Array<{ domain: string; sectionId: string }> }): Promise<{ sections?: Section[]; splitDomain?: string }> {
  const { roots } = ctx;
    if (ctx.signal?.aborted) return {};
    try {
      return await settleBacklog({
        roots, sections: own?.sections, rules: ctx.splitRules, notify: ctx.notify, onSplitDue: ctx.onSplitDue, now: ctx.now,
        landings: own?.landings, extraVectors: own?.extra,
        readSections: () => readSections(roots),
        makeDeps: async () => ({
          roots, writer: w, vectors: own?.vectors ?? await ctx.loadEntryVectors(), rules: ctx.splitRules,
          namer: ctx.namer ?? engineNamer(ctx.engine), partitioner: ctx.partitioner ?? enginePartitioner(ctx.engine),
          cache: ctx.splitCache ?? fileSplitCache(join(roots.denLocal, "split-cache.json")), notify: ctx.notify }) });
    } catch (err) {
      // An idle tick (nothing placed) has nothing to lose: an infra error goes to the tick, which backs off. After a placement it is
      // skipped, so the committed item is still reported.
      if (!own && classifyError(err) === "infra") throw err;
      ctx.notify?.(`sweep: backlog step failed (skipped): ${cleanError(err)}`);
      return {};
    }
}
// An empty (or all-duplicate) inbox still advances the backlog; a split is rendered and committed here.
export async function idleBacklogStep(ctx: SweepContext, w: SweepWriter): Promise<SweepResult> {
  const { roots } = ctx;
    // Heal first: an idle hub never reaches the tick-start reconcile below, so entryIds would stay unwritten on a quiet KB.
    // Writes only when something disagreed (the ~1 MB snapshot is not rewritten on a healthy tree), through the writer's merged (locked) write.
    try {
      const tree = readSections(roots);
      const domains = new Set(tree.map((s) => String(s.domain)));
      if (tree.length && reconcileEntryIds(roots, tree, domains) > 0) {
        await w.writeSectionsMerged(roots, tree, domains);
        ctx.notify?.("sweep: idle tick re-derived entryIds from the section lines");
      }
    } catch (err) {
      ctx.notify?.(`sweep: idle membership heal failed (next tick retries): ${cleanError(err)}`);
    }
    if (ctx.idleBacklog === false) return emptyResult();
    // Place a few entries no section lists (bounded; cached vectors only), the same descent a new entry takes.
    try {
      const tree = readSections(roots);
      if (tree.length) {
        const moved = await placeUnplaced({ roots, sections: tree, loadEntryVectors: ctx.loadEntryVectors, writer: w, notify: ctx.notify });
        const domains = new Set(moved.map((m) => String(tree.find((s) => String(s.id) === m.to)?.domain ?? "")).filter(Boolean));
        for (const d of domains) await w.renderDomain(roots, d);
      }
    } catch (err) {
      ctx.notify?.(`sweep: placing unplaced entries failed (next tick retries): ${cleanError(err)}`);
    }
    // Strip the legacy section: line once every entry is listed (bounded chunk, backed up, verified).
    try {
      await stripSectionLines({ roots, writer: { patchEntry: (r, d, id, c) => (w.patchMaintenance ?? w.patchEntry).call(w, r, d, id, c) }, notify: ctx.notify });
    } catch (err) {
      ctx.notify?.(`sweep: section: line strip failed (next tick retries): ${cleanError(err)}`);
    }
    const r = await backlogStep(ctx, w);
    if (r.splitDomain) {
      try {
        await w.renderDomain(roots, r.splitDomain);
      } catch (err) {
        ctx.notify?.(`sweep: backlog render/commit failed (next tick or reorg re-renders): ${cleanError(err)}`);
      }
      return { ...emptyResult(), touchedDomains: [r.splitDomain] };
    }
    return emptyResult();
  }
