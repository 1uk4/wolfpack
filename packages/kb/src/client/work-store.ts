/**
 * work-store — read/write WorkItem files + append work events.
 *
 * WorkItems are stored as markdown files with YAML frontmatter at
 * domains/<domain>/work/<WorkId>.md. The structured state lives in
 * frontmatter; the body holds freeform plan/notes/log prose.
 *
 * The event log (work-events.jsonl) is the source of truth for stage
 * transitions and structured state. The .md files are the materialized
 * view — always re-derivable from the log via foldWork().
 */
import { existsSync, readFileSync, readdirSync, mkdirSync, appendFileSync, unlinkSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join, dirname } from "node:path";
import { atomicWrite, parseFrontmatter } from "@wolfpack/engine";
import { type KbRoots, workDir, workLedgerFile, assertNotHubMirror } from "../shared/index.js";
import {
  type WorkItem,
  type WorkId,
  WorkEvent,
  parseWorkEvent,
  foldWork,
} from "../schema/work.js";

// ── frontmatter parsing (read) ──────────────────────────────────────────────

export interface ResolvedWorkItem {
  item: WorkItem;
  body: string;
  filePath: string;
}

/**
 * The "## Log" section is generated from the ledger on every render. Strip it
 * (and any stacked copies older renders left behind) when reading, so the body
 * is only the human-written document and re-rendering is idempotent.
 */
export function stripGeneratedLog(body: string): string {
  const m = /(^|\n)## Log\n\n- \*\*/.exec(body);
  return m ? body.slice(0, m.index).trimEnd() : body;
}

function parseWorkFrontmatter(raw: string, filePath: string): ResolvedWorkItem | null {
  const { fields, body } = parseFrontmatter(raw);
  if (!fields.id || fields.nodeType !== "work") return null;

  const item: WorkItem = {
    id: fields.id as WorkItem["id"],
    nodeType: "work",
    kind: fields.kind as WorkItem["kind"],
    domain: fields.domain as WorkItem["domain"],
    area: (fields.area as WorkItem["area"]) ?? null,
    title: String(fields.title ?? ""),
    summary: (fields.summary as string) ?? null,
    stage: fields.stage as WorkItem["stage"],
    assignee: fields.assignee as WorkItem["assignee"],
    successCriteria: (fields.successCriteria as string) ?? null,
    partOf: (fields.partOf as WorkItem["partOf"]) ?? null,
    dependsOn: asStringArray(fields.dependsOn) as WorkItem["dependsOn"],
    blocks: asStringArray(fields.blocks) as WorkItem["blocks"],
    graduated: (fields.graduated as WorkItem["graduated"]) ?? null,
    container: fields.container === true || fields.container === "true",
    standing: fields.standing === true || fields.standing === "true",
    scheduledFor: (fields.scheduledFor as string) ?? null,
    durationMinutes:
      typeof fields.durationMinutes === "number"
        ? fields.durationMinutes
        : (typeof fields.durationMinutes === "string" && fields.durationMinutes !== ""
            ? Number(fields.durationMinutes)
            : null),
    log: Array.isArray(fields.log) ? (fields.log as WorkItem["log"]) : [],
    created: fields.created as WorkItem["created"],
    updated: fields.updated as WorkItem["updated"],
  };
  return { item, body: stripGeneratedLog(body).trim(), filePath };
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  return [];
}

/** Parse a work file's text (no disk access): the item and body, or null when it is not a work file. Used by the hub import. */
export function parseWorkFile(raw: string, filePath = ""): ResolvedWorkItem | null {
  return parseWorkFrontmatter(raw, filePath);
}

// ── read ────────────────────────────────────────────────────────────────────

export function resolveWorkItem(
  roots: KbRoots,
  domain: string,
  id: string,
): ResolvedWorkItem | null {
  const dir = workDir(roots, domain);
  const path = join(dir, `${id}.md`);
  if (!existsSync(path)) return null;
  return parseWorkFrontmatter(readFileSync(path, "utf-8"), path);
}

export function listWorkItems(roots: KbRoots, domain: string): string[] {
  const dir = workDir(roots, domain);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""));
}

// ── write (materialized view) ───────────────────────────────────────────────

function yamlStr(s: string): string {
  return `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function renderWorkItem(item: WorkItem, body: string): string {
  const lines: string[] = ["---"];

  lines.push(`id: ${item.id}`);
  lines.push(`nodeType: work`);
  lines.push(`kind: ${item.kind}`);
  lines.push(`domain: ${item.domain}`);
  if (item.area) lines.push(`area: ${item.area}`);
  lines.push(`title: ${yamlStr(item.title)}`);
  if (item.summary) lines.push(`summary: ${yamlStr(item.summary)}`);
  lines.push(`stage: ${item.stage}`);
  lines.push(`assignee: ${item.assignee}`);
  if (item.successCriteria) lines.push(`successCriteria: ${yamlStr(item.successCriteria)}`);
  if (item.partOf) lines.push(`partOf: ${item.partOf}`);
  if (item.container) lines.push(`container: true`);
  if (item.standing) lines.push(`standing: true`);

  const deps = item.dependsOn ?? [];
  const blks = item.blocks ?? [];

  if (deps.length > 0) {
    lines.push(`dependsOn:`);
    for (const d of deps) lines.push(`  - ${d}`);
  }
  if (blks.length > 0) {
    lines.push(`blocks:`);
    for (const b of blks) lines.push(`  - ${b}`);
  }
  if (item.graduated) lines.push(`graduated: ${item.graduated}`);

  lines.push(`created: ${item.created}`);
  lines.push(`updated: ${item.updated}`);

  lines.push("---");
  lines.push("");
  lines.push(`# ${item.title}`);
  lines.push("");
  if (body) {
    // The H1 is always the current title (written above). Drop any leading
    // H1 lines the body carries, including ones left by an earlier title.
    const cleanBody = body.replace(/^(\s*#[ \t]+[^\n]*\n)+/, "").trimStart();
    lines.push(cleanBody);
  } else {
    lines.push("## Plan");
    lines.push("");
    lines.push("## Notes");
    lines.push("");
  }

  if (item.log.length > 0) {
    lines.push("");
    lines.push("## Log");
    lines.push("");
    for (const entry of item.log) {
      lines.push(`- **${entry.at}** — ${entry.text}`);
    }
  }

  return lines.join("\n") + "\n";
}

export function commitWorkItem(
  roots: KbRoots,
  item: WorkItem,
  body: string = "",
): void {
  const dir = workDir(roots, item.domain as string);
  assertNotHubMirror(dir);
  mkdirSync(dir, { recursive: true });
  atomicWrite(join(dir, `${item.id}.md`), renderWorkItem(item, body));
}

export function deleteWorkItemFile(roots: KbRoots, item: WorkItem): void {
  const path = join(workDir(roots, item.domain as string), `${item.id}.md`);
  if (existsSync(path)) unlinkSync(path);
}

// ── event ledger (source of truth) ──────────────────────────────────────────

/**
 * Parsed-ledger cache, keyed by file path and validated by the ledger's (mtime, size, ino): an append changes size+mtime, an atomic
 * rewrite (tmp + rename, e.g. `hubd work-import`) changes the inode, so every write invalidates it. The events are shared between
 * callers (treated read-only: foldWork builds fresh items); the returned ARRAY is a copy.
 */
const ledgerCache = new Map<string, { sig: string; events: WorkEvent[]; folded?: Map<WorkId, WorkItem> }>();
let foldCount = 0;
/** Test seam: how many full folds loadWorkState has run (a count-based proxy for the CPU a write spends on the ledger). */
export function workFoldCount(): number {
  return foldCount;
}
let ledgerCacheOn = true;
/** Test/benchmark seam: turn the cache off or on (and clear it). */
export function setWorkLedgerCache(on: boolean): void {
  ledgerCacheOn = on;
  ledgerCache.clear();
}

function ledgerSig(file: string): string | undefined {
  try {
    const st = statSync(file);
    return `${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    return undefined;
  }
}

function ledgerSize(file: string): number {
  return statSync(file).size;
}

/** True when the file is empty or its last byte is a newline (so an append starts a fresh line). */
function endsWithNewline(file: string): boolean {
  const size = ledgerSize(file);
  if (size === 0) return true;
  const fd = openSync(file, "r");
  try {
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, size - 1);
    return b[0] === 10;
  } finally {
    closeSync(fd);
  }
}

export function readWorkLedger(roots: KbRoots): WorkEvent[] {
  const file = workLedgerFile(roots);
  const sig = ledgerSig(file);
  if (sig === undefined) {
    ledgerCache.delete(file);
    return [];
  }
  const hit = ledgerCacheOn ? ledgerCache.get(file) : undefined;
  if (hit && hit.sig === sig) return hit.events.slice();
  const events = parseLedgerFile(file);
  if (ledgerCacheOn) {
    if (ledgerCache.size > 64) ledgerCache.clear();
    ledgerCache.set(file, { sig, events });
  }
  return events.slice();
}

function parseLedgerFile(file: string): WorkEvent[] {
  const out: WorkEvent[] = [];
  for (const line of readFileSync(file, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = parseWorkEvent(JSON.parse(line));
      if (parsed) out.push(parsed);
    } catch {
      // skip malformed lines
    }
  }
  return out;
}

/** Who made a write: stamped on each appended event (never over a field the event already has). */
export interface LedgerAttribution {
  by?: string;
  tokenId?: string;
  hostId?: string;
}
let ambientAttribution: LedgerAttribution | undefined;
/**
 * Run a SYNCHRONOUS work-ops call with `attr` merged into every event it appends (at append time, in the one append; the ledger is
 * never rewritten). The hub calls it inside its serial write queue, so one attribution is active at a time.
 */
export function withLedgerAttribution<T>(attr: LedgerAttribution | undefined, fn: () => T): T {
  const prev = ambientAttribution;
  ambientAttribution = attr;
  try {
    const out = fn();
    // The scope is a module global: an async fn would lose it at its first await and could leak it to another write.
    if (out && typeof (out as { then?: unknown }).then === "function") throw new Error("withLedgerAttribution: fn must be synchronous");
    return out;
  } finally {
    ambientAttribution = prev;
  }
}

/**
 * Append events to the work ledger. Every event is validated first and nothing
 * is written if any fails — the reader silently skips invalid lines, so an
 * unvalidated write would leave an orphan event that never folds.
 */
export function appendWorkLedger(roots: KbRoots, events: WorkEvent[]): void {
  if (events.length === 0) return;
  const attr = ambientAttribution;
  const valid = events.map((e) => {
    const stamped = attr ? { ...Object.fromEntries(Object.entries(attr).filter(([, v]) => v !== undefined)), ...e } : e;
    const r = WorkEvent.safeParse(stamped);
    if (!r.success) {
      const issues = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new Error(`Invalid ${e.type} event for ${e.id} — ${issues}`);
    }
    return r.data;
  });
  const file = workLedgerFile(roots);
  mkdirSync(dirname(file), { recursive: true });
  const before = ledgerCacheOn ? ledgerCache.get(file) : undefined;
  const preSig = before ? ledgerSig(file) : undefined;
  const preSize = before && preSig === before.sig ? ledgerSize(file) : -1;
  const cleanEnd = preSize >= 0 && endsWithNewline(file);
  const lines = valid.map((e) => JSON.stringify(e));
  const payload = lines.join("\n") + "\n";
  appendFileSync(file, payload);
  // Our own append must not invalidate the parse cache: when it was current just before, extend it with the lines we wrote.
  // Only when nobody else wrote in between (size grew by exactly our bytes) and our lines start on a fresh line; else re-parse next read.
  if (before && preSig === before.sig) {
    const postSig = ledgerSig(file);
    if (!cleanEnd || !postSig || ledgerSize(file) !== preSize + Buffer.byteLength(payload)) {
      ledgerCache.delete(file);
      return;
    }
    const added: WorkEvent[] = [];
    for (const l of lines) {
      const p = parseWorkEvent(JSON.parse(l));
      if (p) added.push(p);
    }
    if (postSig) ledgerCache.set(file, { sig: postSig, events: before.events.concat(added) });
    else ledgerCache.delete(file);
  }
}

/** Callers get their own mutable copy of each item (shallow, arrays copied): the memo keeps the shared originals and is never handed out. */
function copyState(state: Map<WorkId, WorkItem>): Map<WorkId, WorkItem> {
  const out = new Map<WorkId, WorkItem>();
  for (const [id, item] of state) {
    const c: Record<string, unknown> = { ...item };
    for (const k of Object.keys(c)) if (Array.isArray(c[k])) c[k] = [...(c[k] as unknown[])];
    out.set(id, c as unknown as WorkItem);
  }
  return out;
}

/** Tests only: memoised items are shared, so freeze them to make a mutating caller throw. */
function freezeItem(item: WorkItem): void {
  for (const v of Object.values(item)) if (Array.isArray(v)) Object.freeze(v);
  Object.freeze(item);
}

export function loadWorkState(roots: KbRoots): Map<WorkId, WorkItem> {
  const events = readWorkLedger(roots);
  const entry = ledgerCacheOn ? ledgerCache.get(workLedgerFile(roots)) : undefined;
  // Several reads between two appends (a batch of ops each re-reading the state) share one fold; each caller gets copies it may mutate.
  if (entry?.folded) return copyState(entry.folded);
  foldCount++;
  const state = foldWork(events);
  if (process.env.NODE_ENV === "test") for (const item of state.values()) freezeItem(item);
  if (entry) entry.folded = state;
  return copyState(state);
}
