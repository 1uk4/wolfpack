/**
 * Path resolution — the three storage tiers.
 *
 *   kbBase   — the librarian writes; read-only mirror to wolves via `workerd` kb-sync (from hubd)
 *   opsRoot  — per-wolf lanes (inbox/receipts/rejected), carried by the hub link, not Syncthing
 *   denLocal — the librarian-local, never synced (ledger/vectors/clusters) — the librarian's brain
 */
import { join } from "node:path";
import { safeSegment } from "./safe-path.js";

export interface KbRoots {
  /** knowledge/base — authoritative entries + registry + indexes. */
  kbBase: string;
  /** librarian-ops — message channels. */
  opsRoot: string;
  /** The librarian-local working state (under $WOLF_DEN/kb). Librarian only. */
  denLocal: string;
}

// ── kb-base (shared, read-only to wolves) ───────────────────────────────────
export const entriesDir = (r: KbRoots, domain: string) =>
  join(r.kbBase, "domains", domain, "entries");
/** Prior versions of entries (and retired ones). A SIBLING of entries/, so no
 *  entries-dir reader ever sees it; it syncs with the rest of the domain. */
export const versionsDir = (r: KbRoots, domain: string) =>
  join(r.kbBase, "domains", domain, "versions");
export const entryVersionsDir = (r: KbRoots, domain: string, entryId: string) =>
  join(versionsDir(r, domain), safeSegment(entryId, "entry id"));
/** Retired entries (F8-9): `retired/<id>.md`, hidden from every live read, kept forever, indexed in RETIRED.md. */
export const retiredDir = (r: KbRoots, domain: string) =>
  join(r.kbBase, "domains", domain, "retired");
export const retiredIndexFile = (r: KbRoots, domain: string) =>
  join(r.kbBase, "domains", domain, "RETIRED.md");
export const workDir = (r: KbRoots, domain: string) =>
  join(r.kbBase, "domains", domain, "work");
export const domainIndex = (r: KbRoots, domain: string) =>
  join(r.kbBase, "domains", domain, "INDEX.md");
export const domainDigest = (r: KbRoots, domain: string) =>
  join(r.kbBase, "domains", domain, "_digest.json");
/** Quarantine for contributions that fit no declared domain. The librarian-only; never
 *  inside a domain folder, so it is never mirrored to any wolf. */
export const unclassifiedDir = (r: KbRoots) => join(r.kbBase, "_unclassified");
/** Per-domain topic registry. Lives INSIDE the domain folder so it is distributed
 *  over the hub link to subscribed wolves — the registry is their route
 *  (and coverage map) into the KB. No separate global registry. */
export const domainRegistryFile = (r: KbRoots, domain: string) =>
  join(r.kbBase, "domains", domain, "_registry.md");

// ── librarian-ops (per-wolf lanes) ──────────────────────────────────────────
export const inboxDir = (r: KbRoots, wolf: string) =>
  join(r.opsRoot, "inbox", safeSegment(wolf, "wolf name"));
export const receiptsDir = (r: KbRoots, wolf: string) =>
  join(r.opsRoot, "receipts", safeSegment(wolf, "wolf name"));
/** Record lines the hub's auto-fold dropped from a work item's Record (work-wolfpack-9UtZoUZ). Under opsRoot: not synced, mirrored or exported. */
export const recordArchiveFile = (r: KbRoots, workId: string) =>
  join(r.opsRoot, "record-archive", `${safeSegment(workId, "work id")}.md`);
/** Contributions the sweep gave up on (over budget / repeated failures). Not synced. */
export const parkedDir = (r: KbRoots, wolf: string) =>
  join(r.opsRoot, "parked", safeSegment(wolf, "wolf name"));

// ── den-local (The librarian's brain, never synced) ─────────────────────────────────
export const ledgerFile = (r: KbRoots) =>
  join(r.denLocal, "ledger", "events.jsonl");
export const workLedgerFile = (r: KbRoots) =>
  join(r.denLocal, "ledger", "work-events.jsonl");
/** F11 Activity history: append-only monthly files `ledger/activity-YYYY-MM.jsonl` (month = UTC month of the hub clock at append), never deleted. */
export const activityLedgerDir = (r: KbRoots) => join(r.denLocal, "ledger");
export const activityLedgerFile = (r: KbRoots, month: string) => join(r.denLocal, "ledger", `activity-${month}.jsonl`);
export const vectorsDir = (r: KbRoots) => join(r.denLocal, "vectors");
