/**
 * `KbPort`: the one door from `@wolfpack/memory` to the knowledge base (08-memory.md §2).
 *
 * Distill, graduation and the promote pass do not search, lint or write contributions themselves: the host (wolfd, hubd, the CLI)
 * builds a port over the KB package (`createKbPort` in `@wolfpack/kb/client`: hub search first, the mirror's lexical search
 * offline) and hands it in. Memory's own tests hand in an in-memory port. Decision 0080 records where these types live and which
 * KB helper imports are still left.
 *
 * `nearest` is a hint: a throwing or empty `nearest` never blocks a submit (`nearestHits` swallows it).
 */
import type { EmitDeltaInput, ReceiptsQuery, ReceiptsResult } from "@wolfpack/kb/client";
import type { LintFinding } from "@wolfpack/kb/shared";

/** One existing KB entry offered to distill as a place to merge into. */
export interface NearestHit {
  id: string;
  title: string;
  summary: string;
}

export interface NearestQuery {
  /** The workspace (KB domain) to search. */
  workspace: string;
  query: string;
  limit?: number;
  /** Leave out anchored (initiative) pages. */
  excludeAnchored?: boolean;
}

/** What `lint` checks: a contribution's text. */
export interface LintInput {
  title?: string;
  summary?: string;
  body: string;
  /** Where work ids are allowed: "history" (graduation: History lines only) or "none". */
  workIds?: "none" | "history";
}

/** A contribution to send. Still the KB package's emit shape; F9b-3 replaces it with the typed wire body. */
export type SubmitInput = EmitDeltaInput;

/** What a submit left behind (the contribution as filed). */
export interface SubmitReceipt {
  denTopicId: string;
  contentHash: string;
  domainHint: string;
}

export interface KbPort {
  /** The entries closest to a query. A hint only; may reject, may be empty. */
  nearest(q: NearestQuery): Promise<NearestHit[]>;
  /** Check a contribution's text against the KB's rules. */
  lint(input: LintInput): LintFinding[];
  /**
   * Send a contribution. Returns what was filed, or null when it was skipped (same text sent before) or refused
   * (`onSkip` is told why). Never throws.
   */
  submit(input: SubmitInput, onSkip: (reason: string) => void): SubmitReceipt | null;
  /**
   * One page of the wolf's receipts, one per contribution: workspace, decision (create, merge, reject, parked), target or reason.
   * `null` = unknown (a hub is the target and did not answer), never "none". Decision 0082.
   */
  receipts(q: ReceiptsQuery): Promise<ReceiptsResult | null>;
}

/** `nearest` as a hint: any failure is an empty list. */
export async function nearestHits(kb: Pick<KbPort, "nearest">, q: NearestQuery): Promise<NearestHit[]> {
  try {
    return (await kb.nearest(q)).map(({ id, title, summary }) => ({ id, title, summary }));
  } catch {
    return [];
  }
}
