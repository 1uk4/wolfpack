// boundary-allow: paths: <opsRoot>/inbox, _processed and _bad receipts (lane state); the entry write itself lives in store/commit.
/**
 * commit — all file I/O for a sweep. Pure code. Entries are written FLAT;
 * classification lives in frontmatter so crystallization never moves files.
 */
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { atomicWrite } from "@wolfpack/engine";
import {
  type KbRoots,
  type ParsedContribution,
  receiptsDir,
  unclassifiedDir,
  safeSegment,
  hashTag,
  now,
} from "@wolfpack/kb-store/shared";
import { readEntryMarkdown } from "@wolfpack/kb-store/store";

export { readEntryMarkdown };

export function writeReceipt(
  roots: KbRoots,
  wolf: string,
  c: ParsedContribution,
  outcome: string,
  detail: string,
  routing?: unknown,
  reason?: string,
  /** The workspace the contribution was placed in; default: the contribution's domain hint. */
  workspace?: string
): void {
  // The decision (design 09 §6): create | merge | reject | parked, with the target entry id and a reason where relevant.
  // Optional extra fields: a reader of an older receipt just finds none.
  const routed = routing as { target?: unknown } | undefined;
  const decision = outcome === "create" || outcome === "merge" || outcome === "reject" || outcome === "parked" ? outcome : undefined;
  const targetId = decision === "create" || decision === "merge" ? detail : typeof routed?.target === "string" ? routed.target : undefined;
  const why = decision === "reject" ? detail : decision === "parked" ? reason : undefined;
  const one = (v: string) => v.replace(/\s+/g, " ").trim().slice(0, 300);
  const dir = receiptsDir(roots, wolf);
  mkdirSync(dir, { recursive: true });
  const body = [
    "---",
    `from: ${c.from}`,
    `den_topic_id: ${c.denTopicId}`,
    `outcome: ${outcome}`,
    `processed: ${now()}`,
    ...(decision ? [`decision: ${decision}`] : []),
    ...((workspace ?? c.domainHint) ? [`workspace: ${one(workspace ?? c.domainHint)}`] : []),
    ...(targetId && decision ? [`target_id: ${one(targetId)}`] : []),
    ...(why ? [`reason: ${one(why)}`] : []),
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
 * mirrored — pending a human `wolfpack workspace new`. Records the suggested name.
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

export { renderEntry, commitEntry } from "@wolfpack/kb-store/store";
