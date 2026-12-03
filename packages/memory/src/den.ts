/**
 * Den — the wolf's persistent memory store.
 *
 * Layout:
 *   dens/<wolf>/
 *     memory/
 *       topics/          # Consolidated knowledge topic files
 *       items/           # Live work items
 *       INDEX.md         # Generated from topic/item frontmatter
 *       JOURNEY.md       # Running history across all sessions
 *     sessions.json      # Tracks which sessions have been consolidated
 */
import { existsSync, readFileSync, readdirSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { parseFrontmatter, atomicWrite } from "@wolfpack/engine";
import { assessTopic } from "@wolfpack/kb-core";
import { denLayout, denTopicsDir, listPlaces, placeDir, placeKey, type Place } from "./layout.js";

export { denTopicsDir };

export interface DenTopic {
  id: string;
  title: string;
  summary: string;
  updated: string;
  related: string[];
  body: string;
  filePath: string;
  /** false = held back as private working memory: never emitted to the KB. */
  promotable: boolean;
  promotableReason?: string;
  /** Work tags (frontmatter), if any. A tagged topic never promotes. */
  work?: string;
  feature?: string;
  /** Domain (frontmatter), if any: where a den-only topic promotes to. */
  domain?: string;
  /** `keep_local: true` in the frontmatter: a promote pass never selects this topic. */
  keepLocal?: boolean;
  /** `routing_hint` (frontmatter), if any: the KB entry a den-only topic was routed to before. */
  routingHint?: string;
  /** Focus layout only: the place whose folder holds this file. Absent in a legacy den. */
  place?: Place;
}

export interface DenConfig {
  /** Path to the wolf's den root (e.g. ~/wolves/dens/owner/) */
  denRoot: string;
  /** Wolf name */
  wolfName: string;
}

/**
 * Ensure the den memory directory structure exists.
 */
export function ensureDenDirs(denRoot: string): void {
  mkdirSync(denTopicsDir(denRoot), { recursive: true });
  mkdirSync(join(denRoot, "memory", "items"), { recursive: true });
}

/** An `updated` stamp as a time: "YYYY-MM-DD HH:MM" (UTC) or a bare date (that day at 00:00); unreadable counts as the oldest. */
function updatedMs(s: string): number {
  const t = Date.parse(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(s) ? `${s.replace(" ", "T")}Z` : s);
  return Number.isNaN(t) ? -Infinity : t;
}

/** One id in two places (a crash between a move's copy and removal): the newest copy wins, else the one that is not in the inbox. */
function preferCopy(candidate: { updated: string; place?: Place }, had: { updated: string; place?: Place } | undefined): boolean {
  if (!had) return true;
  const a = updatedMs(candidate.updated);
  const b = updatedMs(had.updated);
  return a > b || (a === b && had.place?.kind === "inbox" && candidate.place?.kind !== "inbox");
}

/**
 * Every den topic: the one reader of the den's topic files. A legacy den reads `memory/topics`; a focus den reads
 * every place (pack, inbox, workspaces) and tags each topic with its place. Ids are unique across places.
 */
export function readDenTopics(denRoot: string): DenTopic[] {
  if (denLayout(denRoot) === "legacy") return readTopicFiles(denTopicsDir(denRoot)).map((f) => f.topic);
  // A crash between the copy and the removal of a move can leave one id in two places: return it once, the newest copy
  // (by `updated`), else the one that is not in the inbox.
  const byId = new Map<string, DenTopic>();
  for (const place of listPlaces(denRoot)) {
    for (const f of readTopicFiles(placeDir(denRoot, place))) {
      const topic = { ...f.topic, place };
      const had = byId.get(topic.id);
      if (preferCopy(topic, had)) byId.set(topic.id, topic);
    }
  }
  return [...byId.values()];
}

/** Same read as readDenTopics, under the name callers of the placed read use. */
export const readPlacedDenTopics = readDenTopics;

/** A den topic that reconcile moved to memory/archive/ once the KB absorbed it. */
export interface ArchivedDenTopic extends DenTopic {
  /** KB entry the receipt named; null for a reject. */
  absorbedInto: string | null;
  /** "" when the file has no absorbed_at: such a stint counts as the oldest. */
  absorbedAt: string;
  /** File mtime: breaks absorbed_at ties between stints of the same id. */
  mtimeMs: number;
}

/** Reconcile names a repeat stint `<id>-<hash10>.md`. */
const STINT_SUFFIX = /-[0-9a-f]{10}$/;

/**
 * Read every archived den topic (memory/archive/). The id comes from the
 * frontmatter, so a subject archived more than once (`<id>-<hash10>.md`) keeps
 * its real id; without one, the filename minus a trailing -<hash10> is used.
 * One file per stint: the same id can appear several times.
 */
export function readArchivedDenTopics(denRoot: string): ArchivedDenTopic[] {
  const dir = join(denRoot, "memory", "archive");
  return readTopicFiles(dir, (stem) => stem.replace(STINT_SUFFIX, "")).map(({ topic, fields, mtimeMs }) => ({
    ...topic,
    absorbedInto: fields.absorbed_into == null || String(fields.absorbed_into) === "null" ? null : String(fields.absorbed_into),
    absorbedAt: fields.absorbed_at == null ? "" : String(fields.absorbed_at),
    mtimeMs,
  }));
}

/**
 * Order of two stints of the same id: later absorbed_at is newer (a missing
 * absorbed_at is oldest); on a tie the newer file mtime wins (reconcile writes
 * each stint when it archives it), then the larger path, so the pick is
 * deterministic.
 */
function compareStints(a: ArchivedDenTopic, b: ArchivedDenTopic): number {
  return a.absorbedAt.localeCompare(b.absorbedAt) || a.mtimeMs - b.mtimeMs || a.filePath.localeCompare(b.filePath);
}

/**
 * The wolf's whole contribution set, for a rebuild of the librarian from scratch
 * (/wolf:resend-all, --emit-den): one topic per id, the latest version only.
 * A pending topic is newer than any archived stint of the same id; otherwise
 * the newest stint wins (compareStints). Rejected stints are included: a
 * rebuild lets the librarian decide again. Archived topics come first, oldest
 * absorbed first, then the pending ones.
 */
export function readResendTopics(denRoot: string): { archived: ArchivedDenTopic[]; pending: DenTopic[] } {
  const pending = readDenTopics(denRoot);
  const pendingIds = new Set(pending.map((t) => t.id));
  const latest = new Map<string, ArchivedDenTopic>();
  for (const t of readArchivedDenTopics(denRoot)) {
    if (pendingIds.has(t.id)) continue;
    const prev = latest.get(t.id);
    if (!prev || compareStints(t, prev) > 0) latest.set(t.id, t);
  }
  const archived = [...latest.values()].sort((a, b) => a.absorbedAt.localeCompare(b.absorbedAt) || a.id.localeCompare(b.id));
  return { archived, pending };
}

interface TopicFile {
  topic: DenTopic;
  fields: Record<string, unknown>;
  mtimeMs: number;
}

/** Parse every topic file in `dir`; `idFromStem` maps a filename stem to the id when the frontmatter has none. */
function readTopicFiles(dir: string, idFromStem: (stem: string) => string = (stem) => stem): TopicFile[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  return files.map((file) => {
    const filePath = join(dir, file);
    const { fields, body } = parseFrontmatter(readFileSync(filePath, "utf-8"));
    const topic: DenTopic = {
      id: String(fields.id ?? idFromStem(file.replace(/\.md$/, ""))),
      title: String(fields.title ?? "Untitled"),
      summary: String(fields.summary ?? ""),
      updated: String(fields.updated ?? ""),
      related: Array.isArray(fields.related) ? (fields.related as string[]) : [],
      body: body.trim(),
      filePath,
      promotable: String(fields.promotable) !== "false",
      promotableReason: fields.promotable_reason ? String(fields.promotable_reason) : undefined,
      ...(fields.work ? { work: String(fields.work) } : {}),
      ...(fields.feature ? { feature: String(fields.feature) } : {}),
      ...(fields.domain ? { domain: String(fields.domain) } : {}),
      ...(String(fields.keep_local) === "true" ? { keepLocal: true } : {}),
      ...(fields.routing_hint ? { routingHint: String(fields.routing_hint) } : {}),
    };
    return { topic, fields, mtimeMs: statSync(filePath).mtimeMs };
  });
}

/**
 * Read the den's journey file.
 */
export function readDenJourney(denRoot: string): string | null {
  const journeyPath = join(denRoot, "memory", "JOURNEY.md");
  if (!existsSync(journeyPath)) return null;
  const content = readFileSync(journeyPath, "utf-8").trim();
  return content || null;
}

/**
 * Write a topic file to the den.
 */
export function writeDenTopic(
  denRoot: string,
  topic: {
    id: string;
    title: string;
    summary: string;
    updated: string;
    related?: string[];
    body: string;
    domain?: string;
    /** Set false (with a reason) to keep the topic in the den but out of the KB. */
    promotable?: boolean;
    promotableReason?: string;
    /** Hash of the session body consolidate wrote; a later mismatch means the file was edited by hand. */
    sessionHash?: string;
  },
  /** The existing file to overwrite when its name differs from `<id>.md`. */
  existing?: {
    filePath: string;
    /** The file is untouched by hand (its body hash matched): title and summary follow the new body too. */
    refreshMeta?: boolean;
  },
  /** Focus layout: the place to file the topic in (folder and `place:` frontmatter). A copy of the id in another place is removed after the write. */
  place?: Place,
): void {
  ensureDenDirs(denRoot);
  const existingPath = existing?.filePath;
  // The one default for a focus den: no place given means the existing file's place, else the inbox (never the invisible legacy folder).
  const given = place ?? (denLayout(denRoot) === "focus"
    ? listPlaces(denRoot).find((p) => existingPath !== undefined && placeDir(denRoot, p) === dirname(existingPath)) ?? ({ kind: "inbox" } as Place)
    : undefined);
  const placed = given && given.kind !== "legacy" ? given : undefined;
  const targetDir = placed ? placeDir(denRoot, placed) : undefined;
  if (targetDir) mkdirSync(targetDir, { recursive: true });
  const filePath = targetDir
    ? existingPath && dirname(existingPath) === targetDir ? existingPath : join(targetDir, `${topic.id}.md`)
    : existingPath ?? join(denTopicsDir(denRoot), `${topic.id}.md`);
  writeTopicFile(topic, existingPath, existing?.refreshMeta, filePath, placed);
  if (!placed) return;
  // Never filed twice: only now that the new copy is written, drop the old one(s).
  const stale = new Set<string>(existingPath ? [existingPath] : []);
  for (const p of listPlaces(denRoot)) stale.add(join(placeDir(denRoot, p), `${topic.id}.md`));
  for (const f of stale) if (f !== filePath && existsSync(f)) unlinkSync(f);
}

function writeTopicFile(
  topic: Parameters<typeof writeDenTopic>[1],
  existingPath: string | undefined,
  refreshMeta: boolean | undefined,
  filePath: string,
  placed: Place | undefined,
): void {
  const existing = { refreshMeta };

  // Updating an existing file: keep its frontmatter (hand-set title, summary, promotable, related, work, feature, ...)
  // and refresh only what the new body drives: updated, session_hash, and promotable when the gate holds the topic.
  if (existingPath && existsSync(existingPath)) {
    const m = /^---\n([\s\S]*?)\n---\n?/.exec(readFileSync(existingPath, "utf-8"));
    if (m) {
      const set: Record<string, string> = { updated: topic.updated };
      if (existing?.refreshMeta) {
        set.title = topic.title;
        set.summary = topic.summary;
      }
      if (topic.sessionHash) set.session_hash = topic.sessionHash;
      if (topic.domain) set.domain = topic.domain;
      if (placed) set.place = placeKey(placed);
      const kept = m[1].split("\n");
      // A hold the gate set carries a promotable_reason; a hand-set flag has none. Once the gate passes, drop only the former.
      const gateHeld = kept.some((l) => /^promotable_reason:/.test(l));
      const drop = new Set<string>(topic.promotable !== false && gateHeld ? ["promotable", "promotable_reason"] : []);
      if (topic.promotable === false) {
        set.promotable = "false";
        set.promotable_reason = (topic.promotableReason ?? "").replace(/\s+/g, " ").trim();
      }
      const out: string[] = [];
      const done = new Set<string>();
      for (const line of kept) {
        const key = /^([A-Za-z_][\w-]*):/.exec(line)?.[1];
        if (key && drop.has(key)) continue;
        if (key && key in set) {
          if (key === "domain") { out.push(line); done.add(key); continue; } // a hand-set domain wins
          out.push(`${key}: ${set[key]}`);
          done.add(key);
        } else out.push(line);
      }
      for (const [k, v] of Object.entries(set)) if (!done.has(k)) out.push(`${k}: ${v}`);
      atomicWrite(filePath, `---\n${out.join("\n")}\n---\n\n${topic.body}\n`);
      return;
    }
  }

  const relatedArr = topic.related ?? [];
  const lines = [
    "---",
    `id: ${topic.id}`,
    `title: ${topic.title}`,
    `summary: ${topic.summary}`,
    `updated: ${topic.updated}`,
    ...(topic.domain ? [`domain: ${topic.domain}`] : []),
    ...(placed ? [`place: ${placeKey(placed)}`] : []),
    ...(topic.sessionHash ? [`session_hash: ${topic.sessionHash}`] : []),
    ...(topic.promotable === false
      ? ["promotable: false", `promotable_reason: ${(topic.promotableReason ?? "").replace(/\s+/g, " ").trim()}`]
      : []),
  ];

  if (relatedArr.length > 0) {
    lines.push("related:");
    for (const r of relatedArr) {
      lines.push(`  - ${r}`);
    }
  } else {
    lines.push("related: []");
  }

  lines.push("---", "", topic.body, "");

  atomicWrite(filePath, lines.join("\n"));
}

/** Hash of a topic body as consolidate records it (whitespace-trimmed). */
export function bodyHash(body: string): string {
  return createHash("sha256").update(body.trim()).digest("hex").slice(0, 16);
}

/** What consolidate needs to know about an existing den topic file to decide whether a hand edit is in it. */
export interface DenTopicState {
  sessionHash: string | null;
  body: string;
  filePath: string;
  /** The `updated` frontmatter stamp (UTC, "YYYY-MM-DD HH:MM"). */
  updated: string;
  mtimeMs: number;
  /** Focus layout only: the place the file lives in. */
  place?: Place;
}

/** Every den topic file's state, keyed by the frontmatter id (the key readDenTopics uses), not the file name. A focus den reads every place. */
export function readDenTopicStates(denRoot: string): Map<string, DenTopicState> {
  const out = new Map<string, DenTopicState>();
  const dirs: Array<{ dir: string; place?: Place }> = denLayout(denRoot) === "focus"
    ? listPlaces(denRoot).map((place) => ({ dir: placeDir(denRoot, place), place }))
    : [{ dir: denTopicsDir(denRoot) }];
  for (const { topic, fields, mtimeMs, place } of dirs.flatMap((d) => readTopicFiles(d.dir).map((f) => ({ ...f, place: d.place })))) {
    if (!preferCopy({ updated: topic.updated, place }, out.get(topic.id))) continue;
    out.set(topic.id, {
      ...(place ? { place } : {}),
      sessionHash: fields.session_hash ? String(fields.session_hash) : null,
      body: topic.body,
      filePath: topic.filePath,
      updated: topic.updated,
      mtimeMs,
    });
  }
  return out;
}

/**
 * Write the den journey file.
 */
export function writeDenJourney(denRoot: string, content: string): void {
  ensureDenDirs(denRoot);
  atomicWrite(join(denRoot, "memory", "JOURNEY.md"), content);
}

// ── Session tracking ─────────────────────────────────────────────────────────

interface SessionRecord {
  sessionId: string;
  consolidatedAt: string;
  topicsProcessed: number;
}

/**
 * Get the list of sessions that have already been consolidated into this den.
 */
export function getConsolidatedSessions(denRoot: string): SessionRecord[] {
  const filePath = join(denRoot, "memory", "sessions.json");
  if (!existsSync(filePath)) return [];
  try {
    return JSON.parse(readFileSync(filePath, "utf-8")) as SessionRecord[];
  } catch {
    return [];
  }
}

/**
 * Mark a session as consolidated.
 */
export function markSessionConsolidated(
  denRoot: string,
  sessionId: string,
  topicsProcessed: number
): void {
  ensureDenDirs(denRoot);
  const records = getConsolidatedSessions(denRoot).filter(
    (r) => r.sessionId !== sessionId
  );
  // Upsert: a session can be promoted many times as it grows; keep one record
  // per session (the latest), not a duplicate per promote.
  records.push({
    sessionId,
    consolidatedAt: new Date().toISOString(),
    topicsProcessed,
  });
  atomicWrite(
    join(denRoot, "memory", "sessions.json"),
    JSON.stringify(records, null, 2) + "\n"
  );
}

/**
 * Durability gate for a topic about to be written to the den. A session-log
 * topic stays in the den (`promotable: false`, with a reason) but is never
 * emitted to the KB. Rewriting the topic as current-state prose clears it.
 */
export function gateDenTopic(topic: { id: string; title: string; summary: string; body: string }): {
  promotable: boolean;
  promotableReason?: string;
} {
  const q = assessTopic(topic);
  return q.promotable ? { promotable: true } : { promotable: false, promotableReason: q.reason };
}
