/**
 * Hub endpoints for the pack-wide KB crawl (work-wolfpack-ZBZPAZ9):
 *   GET  /v1/contributions/receipts   which den topics the curator has curated for the calling wolf
 *   POST /v1/contributions/check      which (topic, hash) pairs the hub already holds, so a release can skip them
 *   POST /v1/kb/match                 best KB matches per candidate entry, for the release review (new / update / duplicate)
 * plus the hub-side secret check on incoming contributions (`secretFindings`).
 *
 * Embeddings: Ollama (env HUBD_OLLAMA_URL, HUBD_OLLAMA_MODEL; unset URL = text matching only). If Ollama is unset, unreachable, slow
 * or answers badly, the whole response falls back to text matching and says so in `method`.
 */
import { DUPLICATE_BODY_SIMILARITY, EMBEDDING_THRESHOLDS, TEXT_THRESHOLDS, bodySimilarity, jaccard, matchLabel, shingles, tokens, type MatchLabel, type Thresholds } from "@wolfpack/kb-read";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { contributionFileName } from "@wolfpack/kb/client";
import { contentHash, isSafeSegment, readReceiptPage, receiptsDir, type KbRoots } from "@wolfpack/kb/shared";
import type { ContributionReceiptPage } from "@wolfpack/protocol";
import { contributionsDir } from "./layout.js";

// ── receipts / check ────────────────────────────────────────────────────────

const TAIL = /-[0-9a-f]{10}\.md$/;

/** Den topic ids in `<lane>/_processed/` (handled by the curator). Files are `<denTopicId>-<hash10>.md`. */
export function curatedTopics(dataDir: string, wolf: string, inboxRoot?: string): string[] {
  const dir = join(inboxRoot ?? join(dataDir, "kb", "ops", "contributions"), wolf, "_processed");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return [...new Set(names.filter((n) => TAIL.test(n) && !n.startsWith(".")).map((n) => n.replace(TAIL, "")))].sort();
}

/** One page of the wolf's typed receipts (reads `limit` files, not every receipt; an old receipt takes its workspace from the handled contribution in the lane). */
export function receiptsPage(roots: KbRoots, dataDir: string, wolf: string, query: { limit?: number; cursor?: string }, inboxRoot?: string): Promise<ContributionReceiptPage> {
  const lane = inboxRoot ? join(inboxRoot, wolf) : contributionsDir(dataDir, wolf);
  return readReceiptPage(receiptsDir(roots, wolf), { ...query, handledDir: join(lane, "_processed") });
}

export const MAX_CHECK_ITEMS = 2000;

/** denTopicIds whose exact (topic, contentHash) the hub already holds for `wolf` (pending or curated). Items without a hash are never unchanged. */
export function unchangedItems(dataDir: string, wolf: string, items: { denTopicId: string; contentHash?: string }[], inboxRoot?: string): string[] {
  const lane = inboxRoot ? join(inboxRoot, wolf) : contributionsDir(dataDir, wolf);
  const out = new Set<string>();
  for (const it of items) {
    if (!it.contentHash) continue;
    let name: string;
    try {
      name = contributionFileName(it.denTopicId, it.contentHash);
    } catch {
      continue; // an unsafe id or bad hash cannot be stored, so it is not held
    }
    if (existsSync(join(lane, name)) || existsSync(join(lane, "_processed", name))) out.add(it.denTopicId);
  }
  return [...out];
}

// ── kb match: moved to @wolfpack/kb-read (work-wolfpack-NUfPSkG); compatibility re-export.
export * from "@wolfpack/kb-read/kb-match";
