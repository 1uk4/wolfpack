/**
 * The shapes memory's `KbPort` speaks, plus the one pure read of the emitted-body copy (decision 0080). They live here, below both
 * `@wolfpack/kb` (which builds and fills them) and `@wolfpack/memory` (which names them), so memory needs no KB import.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ContributionReceiptPage } from "@wolfpack/protocol";
import type { Contribution } from "./schemas/contribution.js";
import type { KbRoots } from "./paths.js";
import { safeSegment } from "./safe-path.js";
import { isTrivialChange } from "./topic-quality.js";

export interface CheckQuery {
  wolf: string;
  items: { denTopicId: string; contentHash?: string }[];
}

export interface CheckResult {
  unchanged?: string[];
  reason?: string;
}

export interface ReceiptsQuery {
  /** The wolf whose receipts to read. Always sent: a host with several wolves answers 400 without it. */
  wolf: string;
  limit?: number;
  /** The `next` of the previous page. */
  cursor?: string;
}

export interface ReceiptsResult extends ContributionReceiptPage {
  source: "hub" | "local";
  /** Only from an older hub that answers the old list alone: every den topic id the curator handled. */
  curated?: string[];
}

/** Last emitted body per den topic, so a later near-identical re-promote can be skipped. */
export function emittedBodyPath(roots: KbRoots, denTopicId: string): string {
  return join(roots.denLocal, "emitted-bodies", `${safeSegment(denTopicId, "den topic id")}.md`);
}

/**
 * True when the topic was emitted before and `body` differs from that emitted
 * version only trivially (whitespace/punctuation/case, or a few lines). Callers
 * skip those re-promotes: a hash change alone is not a meaningful change.
 */
export function isTrivialRepromote(roots: KbRoots, denTopicId: string, body: string): boolean {
  try {
    const p = emittedBodyPath(roots, denTopicId);
    if (!existsSync(p)) return false;
    return isTrivialChange(readFileSync(p, "utf-8"), body);
  } catch {
    return false;
  }
}

export interface EmitDeltaInput {
  roots: KbRoots;
  wolf: string;
  host?: string;
  denTopicId: string;
  change: "create" | "merge" | "update";
  /** change "update": `body` stays the full body (hash, dedupe and the emitted copy use it); the diff is what is sent. */
  update?: { baseHash: string; targets: string[]; diff: string };
  domainHint: string;
  summary: string;
  body: string;
  session?: string;
  /** Submission time ("YYYY-MM-DD HH:MM"; default now). The sweep takes the oldest first. */
  submitted?: string;
  // Temporal provenance (crawl ingestion). All optional.
  sourceCreated?: string;
  sourceUpdated?: string;
  dateBasis?: Contribution["dateBasis"];
  dateConfidence?: Contribution["dateConfidence"];
  currency?: Contribution["currency"];
  sourcePath?: string;
  origin?: Contribution["origin"];
  /** Anchored subject key: routes the contribution by key only. */
  anchor?: string;
  /** Store the body as authored (anchored entries only). */
  verbatim?: boolean;
  /** Anchor key of the entry this one is grouped under. */
  group?: string;
  /** Ordering date within the group (YYYY-MM-DD). */
  groupDate?: string;
  /** Distill's hint: the existing entry this contribution is about. */
  target?: string;
  /** Provenance for the entry's properties (graduation). */
  source?: Contribution["source"];
  /**
   * The wolf's own subscribed domains. When given and non-empty, a `domainHint` outside it is REFUSED (throws): the contribution
   * is never written, so a wolf cannot file knowledge into a domain it is not subscribed to. Omitted/empty = no check.
   */
  allowedDomains?: readonly string[];
  /** Rebuild (resend-all / --emit-den): write even when the body was emitted before. */
  force?: boolean;
}

/** The fields a work-item query may set; every one set must match. */
export interface WorkQuery {
  domain?: string;
  assignee?: string;
  area?: string;
  stage?: string;
  kind?: string;
  partOf?: string;
}
