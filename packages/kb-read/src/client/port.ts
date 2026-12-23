/**
 * The KB-backed `KbPort` the wolf runtime hands to `@wolfpack/memory` (decision 0080). The port's types live in memory
 * (`memory/src/kb-port.ts`); this builds an object of that shape without importing memory, so kb stays below it.
 *
 *  nearest  hub search first (POST /v1/kb/search), the mirror's lexical search when the hub cannot be reached or none is set.
 *  lint     the KB's contribution lint.
 *  submit   today's emit path (tryEmitDelta: a contribution file in the wolf's inbox lane; workerd's feed queues it in the machine outbox).
 *  receipts what the KB decided, per contribution.
 *  check    which topics the hub already holds with the same hash (a dry-run review hint).
 */
import type { KbRoots, LintFinding } from "@wolfpack/kb-store/shared";
import { lintKnowledge } from "@wolfpack/kb-store/shared";
import { tryEmitDelta, type EmitDeltaInput } from "@wolfpack/kb-store/client";
import { kbSearch, type KbHubTarget } from "./search.js";
import { readReceipts, type ReceiptsQuery, type ReceiptsResult } from "./receipts.js";
import { checkContributions, type CheckQuery, type CheckResult } from "./check.js";

export interface KbPortOptions {
  roots: KbRoots;
  /** The hub to search; absent = the mirror alone. */
  hub?: KbHubTarget;
}

export function createKbPort(opts: KbPortOptions): {
  nearest(q: { workspace: string; query: string; limit?: number; excludeAnchored?: boolean }): Promise<Array<{ id: string; title: string; summary: string }>>;
  lint(input: { title?: string; summary?: string; body: string; workIds?: "none" | "history" }): LintFinding[];
  submit(input: EmitDeltaInput, onSkip: (reason: string) => void): { denTopicId: string; contentHash: string; domainHint: string } | null;
  receipts(q: ReceiptsQuery): Promise<ReceiptsResult | null>;
  check(q: CheckQuery): Promise<CheckResult>;
} {
  return {
    async nearest(q) {
      const r = await kbSearch(opts.roots, opts.hub, {
        query: q.query,
        workspace: q.workspace,
        limit: q.limit ?? 6,
        excludeAnchored: q.excludeAnchored ?? false,
      });
      return r.hits.map(({ id, title, summary }) => ({ id, title, summary }));
    },
    lint: (input) => lintKnowledge(input),
    submit: (input, onSkip) => tryEmitDelta(input, onSkip),
    receipts: (q) => readReceipts(opts.roots, opts.hub, q),
    check: (q) => checkContributions(opts.hub, q),
  };
}
