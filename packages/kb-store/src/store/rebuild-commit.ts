/**
 * rebuild-commit — the one write of a rebuild, and its crash recovery.
 *
 * commitRebuild (caller holds the KB lock) validates first and writes nothing
 * if anything is wrong: the entry-file set must be what the plan saw, the
 * sections snapshot must be readable (or the other domains foldable from the
 * ledger), no entry may end up pointing outside the new tree (orphans are
 * placed by vector or the commit aborts), and the new tree must not have
 * collapsed (fewer than half the old sections) unless allowed. Then it takes
 * timestamped backups, writes the new sections.json to an fsynced temp, writes
 * a journal {entries: [{path, section}], renames: [sections temp → final],
 * ledger event}, and applies it: entries first (each re-reads the CURRENT file
 * text and sets only its `section:` line, so recovery never overwrites later
 * edits), sections.json last. recoverRebuild finishes an interrupted commit; it
 * is idempotent, and the sweep, the tick and the next rebuild all call it.
 *
 * Restore: see restoreRebuild / `wolfpack-kb rebuild --restore <timestamp> --yes`.
 */
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseFrontmatter } from "@wolfpack/engine";
import type { KbRoots, KbEvent } from "../shared/index.js";
import { ev } from "../shared/index.js";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { sectionsFile, foldSections, syncEntryIds, readSectionIndex } from "./sections.js";
import { appendLedger, readLedger } from "./ledger.js";
import { cosine } from "./cosine.js";
import { groupOf } from "./anchors.js";
import type { RebuildCommitPlan } from "./rebuild-types.js";

/** Pure: the entry file text with its `section:` line set. */
export function withSectionLine(raw: string, sectionId: string): string {
  if (/^section: .+$/m.test(raw)) return raw.replace(/^section: .+$/m, `section: ${sectionId}`);
  if (/^domain: .+$/m.test(raw)) return raw.replace(/^(domain: .+)$/m, `$1\nsection: ${sectionId}`);
  throw new Error(`entry has neither a 'section:' nor a 'domain:' line; cannot assign ${sectionId}`);
}

export const rebuildJournalFile = (r: KbRoots) => join(r.denLocal, ".rebuild-journal.json");
export const rebuildBadJournalFile = (r: KbRoots) => join(r.denLocal, ".rebuild-journal.bad");
/** Timestamp for backup names: 2026-10-29T10-02-23Z (no colons). */
export const backupStamp = (d = new Date()) =>
  d
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/:/g, "-");
export const sectionsBackupFile = (r: KbRoots, stamp: string) => join(r.denLocal, `sections.json.pre-rebuild-${stamp}`);
export const rebuildOldValuesFile = (r: KbRoots, stamp: string) => join(r.denLocal, `.rebuild-old-sections-${stamp}.json`);
/** Temp files are hidden and do not end in .md, so no entry scan picks them up. the hub-link mirror skips `.rebuild-tmp-*`. */
export const TMP_PREFIX = ".rebuild-tmp-";
const tmpPath = (file: string) => join(dirname(file), `${TMP_PREFIX}${basename(file)}.tmp`);

/** The new tree may not have fewer than this fraction of the old section count (unless allowCollapse). */
export const COLLAPSE_RATIO = 0.5;
/** Only judge collapse for trees of at least this many old sections. */
export const COLLAPSE_MIN_OLD = 4;
export function collapseGuardFires(oldCount: number, newCount: number): boolean {
  return oldCount >= COLLAPSE_MIN_OLD && newCount < oldCount * COLLAPSE_RATIO;
}

interface Journal {
  version: 3;
  domain: string;
  at: string;
  entries: Array<{ path: string; section: string }>;
  renames: Array<{ tmp: string; final: string }>;
  ledger?: KbEvent;
}

export interface CommitHooks {
  /** Test seam: writes one entry file's new text (default: fsynced temp + rename). */
  writeFile?: (path: string, text: string) => void;
  /** Test seam: renames the sections temp into place. */
  rename?: (from: string, to: string) => void;
  /** Vector for an entry that is not in the plan (to place it by similarity). */
  vectorOf?: (entryId: string) => number[] | undefined;
  /** Proceed although the new tree has collapsed (see collapseGuardFires). */
  allowCollapse?: boolean;
  notify?: (msg: string) => void;
  /** The restore-point stamp, when the caller already fixed one (so a copy it made under the same name matches). Default: the clock now. */
  stamp?: string;
}

function writeSynced(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "w");
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
const defaultWrite = (path: string, text: string) => {
  writeSynced(tmpPath(path), text);
  renameSync(tmpPath(path), path);
};

function finish(roots: KbRoots, j: Journal, hooks: CommitHooks): number {
  let n = 0;
  const write = hooks.writeFile ?? defaultWrite;
  for (const e of j.entries) {
    if (!existsSync(e.path)) continue;
    const raw = readFileSync(e.path, "utf-8");
    let next: string;
    try {
      next = withSectionLine(raw, e.section);
    } catch {
      continue;
    }
    if (next === raw) continue;
    write(e.path, next);
    n++;
  }
  const rename = hooks.rename ?? renameSync;
  for (const r of j.renames)
    if (existsSync(r.tmp)) {
      rename(r.tmp, r.final);
      n++;
    }
  if (j.ledger) {
    const dup = readLedger(roots).some((e) => e.t === "sections_replaced" && e.at === j.ledger!.at && (e as { domain: string }).domain === j.domain);
    if (!dup) appendLedger(roots, [j.ledger]);
  }
  rmSync(rebuildJournalFile(roots), { force: true });
  return n;
}

function removeStaleTemps(roots: KbRoots): void {
  const dRoot = join(roots.kbBase, "domains");
  const dirs = [dirname(sectionsFile(roots))];
  if (existsSync(dRoot)) for (const d of readdirSync(dRoot)) dirs.push(join(dRoot, d, "entries"));
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) if (f.startsWith(TMP_PREFIX)) rmSync(join(dir, f), { force: true });
  }
}

/**
 * Finish a commit that was interrupted after its journal was written. Idempotent.
 * Returns the writes completed. An unreadable journal is moved to .rebuild-journal.bad,
 * stale temps are deleted, and `notify` is told once.
 */
export interface RecoverResult {
  /** Writes finished. */
  n: number;
  /** True only when THIS call moved an unreadable journal to .rebuild-journal.bad (a stale .bad file proves nothing). */
  quarantined: boolean;
}

export function recoverRebuild(roots: KbRoots, hooks: CommitHooks = {}): RecoverResult {
  const jf = rebuildJournalFile(roots);
  if (!existsSync(jf)) return { n: 0, quarantined: false };
  let j: Journal;
  try {
    j = JSON.parse(readFileSync(jf, "utf-8")) as Journal;
    if (j.version !== 3 || !Array.isArray(j.entries) || !Array.isArray(j.renames)) throw new Error("unsupported journal");
  } catch (err) {
    (hooks.rename ?? renameSync)(jf, rebuildBadJournalFile(roots));
    // A rename that did not take effect (or a hook that pretends) must not be reported as quarantined: check the journal is gone.
    if (existsSync(jf)) throw new Error("quarantine failed: the journal is still present after the rename");
    removeStaleTemps(roots);
    hooks.notify?.(
      `rebuild journal unreadable (${err instanceof Error ? err.message : err}); moved to ${rebuildBadJournalFile(roots)} and stale temp files removed. Check the KB with \`status\`; restore with \`rebuild --restore\` if needed`,
    );
    return { n: 0, quarantined: true };
  }
  return { n: finish(roots, j, hooks), quarantined: false };
}

/** The domain of a pending journal, if any (for re-rendering after recovery). */
export function pendingJournalDomain(roots: KbRoots): string | null {
  try {
    return (JSON.parse(readFileSync(rebuildJournalFile(roots), "utf-8")) as Journal).domain ?? null;
  } catch {
    return null;
  }
}

export const entryFiles = (eDir: string) =>
  existsSync(eDir)
    ? readdirSync(eDir)
        .filter((f) => f.endsWith(".md") && !f.startsWith("."))
        .sort()
    : [];

/** The sections of the OTHER domains, never silently dropped: from the snapshot, else folded from the ledger, else abort. */
function otherDomainSections(roots: KbRoots, domain: string, notify?: (msg: string) => void): Section[] {
  const sf = sectionsFile(roots);
  let all: Section[] | null = null;
  if (existsSync(sf)) {
    try {
      const j = JSON.parse(readFileSync(sf, "utf-8"));
      if (Array.isArray(j)) all = j as Section[];
    } catch {
      /* fall through */
    }
  }
  if (all) return all.filter((s) => String(s.domain) !== domain);
  const folded = foldSections(readLedger(roots)).filter((s) => String(s.domain) !== domain);
  if (folded.length)
    notify?.(
      `rebuild: ${sf} is ${existsSync(sf) ? "unparsable" : "missing"}; the other domains' ${folded.length} section(s) were folded from the ledger and have NO centroids until a bootstrap recomputes them (the next reorg/rebuild does)`,
    );
  const dRoot = join(roots.kbBase, "domains");
  const missing = existsSync(dRoot)
    ? readdirSync(dRoot).filter((d) => d !== domain && entryFiles(join(dRoot, d, "entries")).length > 0 && !folded.some((s) => String(s.domain) === d))
    : [];
  if (missing.length) {
    throw new Error(
      `rebuild: ${sf} is ${existsSync(sf) ? "unparsable" : "missing"} and the ledger has no sections for ${missing.join(", ")}; writing a new snapshot would drop those trees. Aborting (nothing was written)`,
    );
  }
  return folded;
}

/**
 * ONE commit for the domain. Caller holds the KB lock. Throws, having written nothing, when a
 * check fails. `plan.fileIds` (the entry files the plan was made from) must match the directory now.
 */
export function commitRebuild(roots: KbRoots, plan: RebuildCommitPlan, hooks: CommitHooks = {}): { entriesWritten: number; orphansPlaced: string[] } {
  if (recoverRebuild(roots, hooks).quarantined)
    throw new Error(
      "rebuild: an unreadable journal from an earlier rebuild was just quarantined (.rebuild-journal.bad); aborting. Check the KB with `status` and re-run",
    );
  const eDir = join(roots.kbBase, "domains", plan.domain, "entries");
  const newIds = new Set(plan.state.sections.map((s) => String(s.id)));
  if (newIds.size !== plan.state.sections.length) throw new Error("rebuild: duplicate section ids in the plan; aborting");

  // ── the entry set must be what the plan saw (the plan was made outside the lock) ──
  const files = entryFiles(eDir);
  if (plan.fileIds) {
    const now = new Set(files.map((f) => f.slice(0, -3)));
    const was = new Set(plan.fileIds);
    const added = [...now].filter((i) => !was.has(i)),
      gone = [...was].filter((i) => !now.has(i));
    if (added.length || gone.length) {
      throw new Error(
        `rebuild: the entries changed while the plan was made (${added.length} added, ${gone.length} removed); aborting, nothing was written. Run the rebuild again`,
      );
    }
  }

  // ── collapse guard ──
  if (!hooks.allowCollapse && plan.oldSectionCount !== undefined && collapseGuardFires(plan.oldSectionCount, plan.state.sections.length)) {
    throw new Error(
      `rebuild: the new tree has ${plan.state.sections.length} sections, fewer than half of the current ${plan.oldSectionCount}; aborting. Re-run with --allow-collapse if that is intended`,
    );
  }

  // ── targets: planned entries, grouped entries (pinned to their holder), orphans ──
  const target = new Map<string, string>(plan.state.assignment);
  for (const [g, holder] of plan.grouped) {
    const sec = plan.state.assignment.get(holder);
    if (!sec) throw new Error(`rebuild: grouped entry ${g} has holder ${holder} which is not in the plan; aborting`);
    target.set(g, sec);
  }
  const leaves = plan.state.sections.filter((s) => !plan.state.sections.some((c) => String(c.parent) === String(s.id)));
  const pool = leaves.length ? leaves : plan.state.sections;
  const oldValues: Record<string, string> = {};
  const orphansPlaced: string[] = [];
  const raws = new Map<string, string>();
  const listedNow = readSectionIndex(roots);
  for (const f of files) {
    const id = f.slice(0, -3);
    const raw = readFileSync(join(eDir, f), "utf-8");
    raws.set(id, raw);
    oldValues[id] = String(listedNow.get(id) || parseFrontmatter(raw).fields.section || ""); // listed wins; a stale or missing line only answers for an unlisted entry
    if (target.has(id)) continue;
    const vec = hooks.vectorOf?.(id);
    if (vec && pool.length) {
      const best = pool.reduce((b, l) => (cosine(vec, l.centroid) > cosine(vec, b.centroid) ? l : b));
      target.set(id, String(best.id));
      orphansPlaced.push(id);
    } else if (newIds.has(oldValues[id])) {
      target.set(id, oldValues[id]); // already points into the new tree
    } else {
      throw new Error(
        `rebuild: entry ${id} is not in the plan, has no vector, and its section "${oldValues[id]}" is not in the new tree; aborting (nothing was written)`,
      );
    }
  }
  for (const [id, sec] of target) if (!newIds.has(sec)) throw new Error(`rebuild: ${id} would point at ${sec}, which is not in the new tree; aborting`);

  // ── the other domains' trees must survive the snapshot rewrite ──
  const others = otherDomainSections(roots, plan.domain, hooks.notify);

  // ── timestamped backups ──
  const stamp = hooks.stamp ?? backupStamp();
  const sf = sectionsFile(roots);
  if (existsSync(sf)) copyFileSync(sf, sectionsBackupFile(roots, stamp));
  writeSynced(rebuildOldValuesFile(roots, stamp), JSON.stringify({ format: 2, domain: plan.domain, at: new Date().toISOString(), entries: {} }, null, 1)); // format 2: the restore point is the sections copy alone; entry files are never part of it

  // ── sections temp (fsynced), then the journal, then apply ──
  const journalEntries: Journal["entries"] = []; // a rebuild writes no entry file: membership is _sections.json alone
  const sectionsTmp = tmpPath(sf);
  // entryIds = the entries the target map puts in each section (the same map that sets the `section:` lines), in the same write
  const idsBySection = new Map<string, string[]>();
  for (const [id, sec] of [...target].sort()) if (raws.has(id)) idsBySection.set(sec, [...(idsBySection.get(sec) ?? []), id]);
  const newSections = plan.state.sections.map((s) => ({ ...s, entryIds: idsBySection.get(String(s.id)) ?? [] }));
  try {
    writeSynced(sectionsTmp, JSON.stringify([...others, ...newSections], null, 2));
    // The ledger snapshot carries no centroids (they are derived; foldSections leaves them empty and a bootstrap recomputes them).
    const snapshot = newSections.map(({ centroid: _c, ...rest }) => rest) as unknown as Array<Record<string, unknown>>;
    const journal: Journal = {
      version: 3,
      domain: plan.domain,
      at: new Date().toISOString(),
      entries: journalEntries,
      renames: [{ tmp: sectionsTmp, final: sf }],
      ledger: ev.sectionsReplaced(plan.domain, snapshot),
    };
    writeSynced(rebuildJournalFile(roots), JSON.stringify(journal));
    finish(roots, journal, hooks);
    return { entriesWritten: journalEntries.length, orphansPlaced };
  } catch (err) {
    // Before the journal exists nothing is committed: drop the temp. After it, recovery finishes the job.
    if (!existsSync(rebuildJournalFile(roots))) rmSync(sectionsTmp, { force: true });
    throw err;
  }
}

/** True while a rebuild journal is on disk (a commit was interrupted or is in flight). */
export const rebuildJournalPresent = (r: KbRoots): boolean => existsSync(rebuildJournalFile(r));
/** True while a quarantined journal awaits an operator. */
export const rebuildBadJournalPresent = (r: KbRoots): boolean => existsSync(rebuildBadJournalFile(r));
/** Modification time of the journal in ms; throws when it is gone. */
export const rebuildJournalMtimeMs = (r: KbRoots): number => statSync(rebuildJournalFile(r)).mtimeMs;
/** Move the journal aside to `.rebuild-journal.bad` (`rename` is a test seam). Throws when the move fails. */
export function quarantineRebuildJournal(r: KbRoots, rename: (from: string, to: string) => void = renameSync): void {
  rename(rebuildJournalFile(r), rebuildBadJournalFile(r));
}
/** The domain a restore point (stamp) belongs to. */
export function rebuildRestorePointDomain(r: KbRoots, stamp: string): string {
  return JSON.parse(readFileSync(rebuildOldValuesFile(r, stamp), "utf-8")).domain as string;
}

/** Copy a domain's entries dir and the sections file into `copyDir` (`entries/`, `_sections.json`): the restore point `applyPlanFile` takes before it commits. */
export function copyDomainBackup(roots: KbRoots, domain: string, copyDir: string): void {
  mkdirSync(copyDir, { recursive: true });
  cpSync(join(roots.kbBase, "domains", domain, "entries"), join(copyDir, "entries"), { recursive: true });
  if (existsSync(sectionsFile(roots))) copyFileSync(sectionsFile(roots), join(copyDir, "_sections.json"));
}

/** Leftover rebuild temp files in a domain's entries dir (for tests and diagnostics). */
export function listRebuildTemps(roots: KbRoots, domain: string): string[] {
  const eDir = join(roots.kbBase, "domains", domain, "entries");
  return existsSync(eDir) ? readdirSync(eDir).filter((f) => f.startsWith(TMP_PREFIX)) : [];
}

/** Backups a rebuild left, newest last: the timestamps usable with restoreRebuild. */
export function listRebuildBackups(roots: KbRoots): string[] {
  if (!existsSync(roots.denLocal)) return [];
  return readdirSync(roots.denLocal)
    .map((f) => /^\.rebuild-old-sections-(.+)\.json$/.exec(f)?.[1])
    .filter((s): s is string => !!s)
    .sort();
}

export interface RestoreResult {
  entriesRestored: number;
  /** Entries whose old section no longer exists, placed on the nearest leaf of the restored tree. */
  rehomed: string[];
  /** Entries pointing at a section the restored tree lacks that could not be re-homed (no vector): listed for the operator. */
  unresolved: string[];
  /** Sections of the domain after the restore. */
  sections: number;
}

/**
 * Restore ONE domain to the state before the rebuild stamped `stamp`. Domain-scoped: only that domain's backed-up
 * sections replace the current ones; every other domain's sections stay exactly as they are now (they may have changed
 * since the backup). Every entry of the domain gets its old `section:` line back; an entry whose section is not in the
 * restored tree (created since, or already dangling) is placed on the nearest leaf by vector when `vectorOf` knows it,
 * and reported otherwise. A centroid-less sections_replaced event is appended so the ledger fold agrees. Caller holds the
 * KB lock; rendering the registry/digest/INDEX is done by restoreAndRender (rebuild-recover.ts).
 */
export function restoreRebuild(roots: KbRoots, stamp: string, hooks: Pick<CommitHooks, "vectorOf" | "notify" | "rename"> = {}): RestoreResult {
  const backup = sectionsBackupFile(roots, stamp),
    map = rebuildOldValuesFile(roots, stamp);
  if (!existsSync(map)) throw new Error(`restore: no old-sections map for ${stamp}; known: ${listRebuildBackups(roots).join(", ") || "none"}`);
  if (!existsSync(backup)) throw new Error(`restore: no sections backup for ${stamp}; refusing to restore entries without the tree they point into`);
  if (recoverRebuild(roots).quarantined)
    throw new Error("restore: an unreadable rebuild journal was just quarantined (.rebuild-journal.bad); check the KB with `status`, then re-run the restore");
  const { domain, entries, format } = JSON.parse(readFileSync(map, "utf-8")) as { domain: string; entries: Record<string, string>; format?: number };
  let backed: Section[];
  try {
    backed = JSON.parse(readFileSync(backup, "utf-8")) as Section[];
  } catch {
    throw new Error(`restore: ${backup} is unparsable; nothing was changed`);
  }
  const restored = backed.filter((s) => String(s.domain) === domain);
  if (!restored.length) throw new Error(`restore: the backup holds no sections for domain "${domain}"; nothing was changed`);
  const ids = new Set(restored.map((s) => String(s.id)));
  const sf = sectionsFile(roots);
  let current: Section[] = [];
  if (existsSync(sf)) {
    try {
      const j = JSON.parse(readFileSync(sf, "utf-8"));
      if (Array.isArray(j)) current = j as Section[];
    } catch {
      /* treated as empty: the other domains are folded below */
    }
  }
  const others = current.length ? current.filter((s) => String(s.domain) !== domain) : otherDomainSections(roots, domain, hooks.notify);

  const leaves = restored.filter((s) => !restored.some((c) => String(c.parent) === String(s.id)));
  const eDir = join(roots.kbBase, "domains", domain, "entries");
  const result: RestoreResult = { entriesRestored: 0, rehomed: [], unresolved: [], sections: restored.length };
  if (format === 2) {
    // New-format restore point: the sections copy is the whole point. Swap the domain's sections back; touch no entry file.
    const onDisk = new Set(entryFiles(eDir).map((f) => f.slice(0, -3)));
    const listed = new Set<string>();
    for (const s of restored) {
      const kept = ((s as unknown as { entryIds?: string[] }).entryIds ?? []).filter((id) => onDisk.has(id) && !listed.has(id));
      (s as unknown as { entryIds: string[] }).entryIds = kept;
      for (const id of kept) listed.add(id);
    }
    // entries created since the backup are not in it: a (stale) line naming a restored section, else the nearest leaf, else they stay in the digest's Unplaced bucket (never dropped)
    const usable = leaves.filter((l) => l.centroid && l.centroid.length > 0);
    for (const id of [...onDisk].sort()) {
      if (listed.has(id)) continue;
      const line = String(parseFrontmatter(readFileSync(join(eDir, `${id}.md`), "utf-8")).fields.section ?? "");
      const vec = hooks.vectorOf?.(id);
      let to = ids.has(line) ? line : "";
      if (!to && vec && usable.length) {
        to = String(usable.reduce((b, l) => (cosine(vec, l.centroid) > cosine(vec, b.centroid) ? l : b)).id);
        result.rehomed.push(id);
      }
      const sec = restored.find((s) => String(s.id) === to);
      if (sec) (sec as unknown as { entryIds: string[] }).entryIds = [...(sec as unknown as { entryIds: string[] }).entryIds, id].sort();
      else result.unresolved.push(id);
    }
    for (const s of restored) {
      s.memberCount = (s as unknown as { entryIds: string[] }).entryIds.length;
      s.dirty = true;
    }
    writeRestored(roots, stamp, domain, restored, others, hooks);
    return result;
  }
  const wanted = new Map<string, string>();
  for (const f of entryFiles(eDir)) {
    const id = f.slice(0, -3);
    const raw = readFileSync(join(eDir, f), "utf-8");
    const cur = String(parseFrontmatter(raw).fields.section ?? "");
    const old = entries[id];
    if (old && ids.has(old)) {
      wanted.set(id, old);
      continue;
    }
    // not in the map, or its old section is gone: a section that exists in the restored tree stays; else nearest leaf
    if (ids.has(cur)) continue;
    const vec = hooks.vectorOf?.(id);
    const usable = leaves.filter((l) => l.centroid && l.centroid.length > 0);
    if (vec && usable.length) {
      const best = usable.reduce((b, l) => (cosine(vec, l.centroid) > cosine(vec, b.centroid) ? l : b));
      wanted.set(id, String(best.id));
      result.rehomed.push(id);
    } else {
      result.unresolved.push(id);
    }
  }
  for (const [id, sec] of wanted) {
    const file = join(eDir, `${id}.md`);
    const raw = readFileSync(file, "utf-8");
    const next = withSectionLine(raw, sec);
    if (next !== raw) {
      defaultWrite(file, next);
      result.entriesRestored++;
    }
  }
  // The restored sections' counts come from the entries as they are NOW (some were created or re-homed since the backup),
  // and they are marked dirty so the next label pass re-checks their names.
  const counts = new Map<string, number>();
  for (const f of entryFiles(eDir)) {
    const raw = readFileSync(join(eDir, f), "utf-8");
    if (groupOf(raw)) continue;
    const sec = String(parseFrontmatter(raw).fields.section ?? "");
    if (sec) counts.set(sec, (counts.get(sec) ?? 0) + 1);
  }
  for (const s of restored) {
    s.memberCount = counts.get(String(s.id)) ?? 0;
    s.dirty = true;
  }
  syncEntryIds(roots, restored, [domain]); // membership as the entry lines are now, in the snapshot and the ledger event
  writeRestored(roots, stamp, domain, restored, others, hooks);
  return result;
}

/**
 * Ledger event FIRST, then the snapshot rename: if the process dies between them, the ledger already says "restored"
 * and re-running the restore (idempotent: same snapshot) completes it. If the ledger append itself fails nothing else was written yet.
 */
function writeRestored(roots: KbRoots, stamp: string, domain: string, restored: Section[], others: Section[], hooks: Pick<CommitHooks, "rename">): void {
  const sf = sectionsFile(roots);
  const snapshot = restored.map(({ centroid: _c, ...rest }) => rest) as unknown as Array<Record<string, unknown>>;
  appendLedger(roots, [ev.sectionsReplaced(domain, snapshot)]);
  try {
    writeSynced(tmpPath(sf), JSON.stringify([...others, ...restored], null, 2));
    (hooks.rename ?? renameSync)(tmpPath(sf), sf);
  } catch (err) {
    rmSync(tmpPath(sf), { force: true });
    throw new Error(
      `restore: the ledger was updated but writing ${sf} failed (${err instanceof Error ? err.message : err}); re-run \`rebuild --restore ${stamp} --yes\` to finish`,
    );
  }
}
