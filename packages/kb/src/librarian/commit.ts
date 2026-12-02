// boundary-allow: receipts, _processed and _bad are curate lane state under the ops root (not storage); the entry write itself lives in store/commit.
/**
 * commit — all file I/O for a sweep. Pure code. Entries are written FLAT;
 * classification lives in frontmatter so crystallization never moves files.
 */
import { existsSync, readFileSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { execFileSync } from "node:child_process";
import { atomicWrite } from "@wolfpack/engine";
import {
  type KbRoots,
  type ParsedContribution,
  entriesDir,
  receiptsDir,
  unclassifiedDir,
  safeSegment,
  hashTag,
  now,
} from "../shared/index.js";
import type { Entry } from "../schema/knowledge.js";
import { snapshotIfChanged } from "./versions.js";
import { recordEntryMoves } from "./sections.js";
import { readEntryMarkdown } from "../store/index.js";

export { readEntryMarkdown };

export function writeReceipt(
  roots: KbRoots,
  wolf: string,
  c: ParsedContribution,
  outcome: string,
  detail: string,
  routing?: unknown
): void {
  const dir = receiptsDir(roots, wolf);
  mkdirSync(dir, { recursive: true });
  const body = [
    "---",
    `from: ${c.from}`,
    `den_topic_id: ${c.denTopicId}`,
    `outcome: ${outcome}`,
    `processed: ${now()}`,
    // One-line JSON: how the sweep routed this contribution (see RoutingRecord).
    ...(routing ? [`routing: ${JSON.stringify(routing)}`] : []),
    "---",
    "",
    detail,
    "",
  ].join("\n");
  atomicWrite(join(dir, `${safeSegment(c.denTopicId, "den topic id")}-${hashTag(c.contentHash)}.md`), body);
}

/** Move a handled contribution out of the inbox into a sibling _processed/. */
export function markProcessed(c: ParsedContribution): void {
  if (!existsSync(c.filePath)) return;
  const dir = join(dirname(c.filePath), "_processed");
  mkdirSync(dir, { recursive: true });
  renameSync(c.filePath, join(dir, basename(c.filePath)));
}

/**
 * Quarantine a contribution that fits no declared domain. Entry-first still
 * holds (committed immediately) but into a librarian-only holding area that is NEVER
 * mirrored — pending a human `wolfpack domain add`. Records the suggested name.
 */
export function quarantine(
  roots: KbRoots,
  c: ParsedContribution,
  suggestedDomain: string,
): void {
  const dir = unclassifiedDir(roots);
  mkdirSync(dir, { recursive: true });
  const body = [
    "---",
    `from: ${c.from}`,
    `den_topic_id: ${c.denTopicId}`,
    `suggested_domain: ${suggestedDomain}`,
    `content_hash: ${c.contentHash}`,
    `quarantined: ${now()}`,
    "---",
    "",
    c.summary,
    "",
    c.body,
    "",
  ].join("\n");
  atomicWrite(join(dir, `${safeSegment(c.denTopicId, "den topic id")}-${hashTag(c.contentHash)}.md`), body);
}

export { gitCommit, renderEntry, commitEntry } from "../store/index.js";
