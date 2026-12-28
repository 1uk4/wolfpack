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
import { randomBytes } from "node:crypto";
import { now } from "../shared/ids.js";
import { atomicWrite, parseFrontmatter } from "@wolfpack/engine";
import { type KbRoots, workDir, workLedgerFile, assertNotHubMirror } from "../shared/index.js";
import { type WorkItem, type WorkId, type Loop, LoopSchema, storedLoop, WorkEvent, parseWorkEvent, doneStageName, foldWork } from "@wolfpack/kb-core/work";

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

const isLegacyInboxFields = (fields: Record<string, unknown>): boolean => fields.container === true || fields.container === "true";

/** True for a work file's text that is an old Inbox container (`container: true`). Such a file is not an item any more; its children read as top level. */
export function isLegacyInboxFile(raw: string): boolean {
  return isLegacyInboxFields(parseFrontmatter(raw).fields);
}

/**
 * `loop:` and `loopModel:` (the pick, apart so that an older release still reads the block) are each one single-quoted JSON line
 * (an apostrophe is \u0027). A value that does not parse is dropped: the ledger fold is the truth.
 */
function parseLoopFields(block: unknown, pick: unknown): { loop?: Loop } {
  const loop = parseJsonField("loop block", block, LoopSchema);
  if (!loop) return {};
  const model = parseJsonField("loop model", pick, LoopSchema.shape.model);
  return { loop: model ? { ...loop, model } : loop };
}

function parseJsonField<T>(
  what: string,
  v: unknown,
  schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } } },
): T | undefined {
  if (typeof v !== "string" || !v) return undefined;
  try {
    const r = schema.safeParse(JSON.parse(v));
    if (r.success) return r.data;
    console.warn(`work item ${what} ignored (invalid): ${r.error.issues.map((i) => i.message).join("; ")}`);
  } catch (e) {
    console.warn(`work item ${what} ignored (unparseable JSON): ${(e as Error).message}`);
  }
  return undefined;
}

function parseWorkFrontmatter(raw: string, filePath: string): ResolvedWorkItem | null {
  const { fields, body } = parseFrontmatter(raw);
  if (!fields.id || fields.nodeType !== "work") return null;
  if (isLegacyInboxFields(fields)) return null; // the old Inbox container no longer exists (F7-4)

  const item: WorkItem = {
    id: fields.id as WorkItem["id"],
    nodeType: "work",
    kind: fields.kind as WorkItem["kind"],
    domain: fields.domain as WorkItem["domain"],
    area: (fields.area as WorkItem["area"]) ?? null,
    title: String(fields.title ?? ""),
    summary: (fields.summary as string) ?? null,
    // A file written before F6-11 may carry the legacy `archived` stage: read it as the flag at `shipped` (the fallback).
    stage: (fields.stage === "archived" ? doneStageName() : fields.stage) as WorkItem["stage"],
    assignee: fields.assignee as WorkItem["assignee"],
    successCriteria: (fields.successCriteria as string) ?? null,
    partOf: (fields.partOf as WorkItem["partOf"]) ?? null,
    dependsOn: asStringArray(fields.dependsOn) as WorkItem["dependsOn"],
    blocks: asStringArray(fields.blocks) as WorkItem["blocks"],
    graduated: (fields.graduated as WorkItem["graduated"]) ?? null,
    standing: fields.standing === true || fields.standing === "true",
    ...(fields.archived === true || fields.archived === "true" || fields.stage === "archived" ? { archived: true } : {}),
    scheduledFor: (fields.scheduledFor as string) ?? null,
    durationMinutes:
      typeof fields.durationMinutes === "number"
        ? fields.durationMinutes
        : typeof fields.durationMinutes === "string" && fields.durationMinutes !== ""
          ? Number(fields.durationMinutes)
          : null,
    schedule: fields.scheduledFor ? { at: String(fields.scheduledFor), minutes: scheduleMinutes(fields.durationMinutes) } : null,
    ...parseLoopFields(fields.loop, fields.loopModel),
    created: fields.created as WorkItem["created"],
    updated: fields.updated as WorkItem["updated"],
  };
  return { item, body: stripGeneratedLog(body).trim(), filePath };
}

function scheduleMinutes(v: unknown): number | null {
  if (typeof v === "number") return v;
  return typeof v === "string" && v !== "" ? Number(v) : null;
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

export function resolveWorkItem(roots: KbRoots, domain: string, id: string): ResolvedWorkItem | null {
  const dir = workDir(roots, domain);
  const path = join(dir, `${id}.md`);
  const pending = txFor(roots)?.bodies.get(id);
  if (!existsSync(path)) {
    if (pending === undefined) return null;
    const item = loadWorkState(roots).get(id as WorkId);
    return item ? { item, body: pending, filePath: path } : null;
  }
  const disk = parseWorkFrontmatter(readFileSync(path, "utf-8"), path);
  return disk && pending !== undefined ? { ...disk, body: pending } : disk;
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

/** @internal Top-level keys renderWorkItem owns; a guard test keeps it in sync with the render. */
export const RENDERED_KEYS = new Set([
  "id",
  "nodeType",
  "kind",
  "domain",
  "area",
  "title",
  "summary",
  "stage",
  "assignee",
  "successCriteria",
  "partOf",
  "standing",
  "archived",
  "dependsOn",
  "blocks",
  "graduated",
  "created",
  "updated",
  "revision",
  "scheduledFor",
  "durationMinutes",
  "loop",
  "loopModel",
]);

/** What a hand-written file holds that the render would lose: its `created` as written, and every top-level key the render does not own (with its continuation lines), in file order. */
function carriedFrontmatter(raw: string): { created?: string; extra: string[] } {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw)?.[1];
  if (fm === undefined) return { extra: [] };
  const extra: string[] = [];
  let created: string | undefined;
  let keep = false;
  for (const line of fm.split(/\r?\n/)) {
    const m = /^("[^"]*"|'[^']*'|[A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (m) {
      keep = !RENDERED_KEYS.has(m[1]!);
      if (m[1] === "created" && m[2]!.trim()) created = m[2]!.trim();
      if (keep) extra.push(line);
    } else if (keep && (line.trim() === "" || /^\s/.test(line) || line.startsWith("- "))) extra.push(line);
    else keep = false;
  }
  return { ...(created ? { created } : {}), extra };
}

/** @internal exported for the RENDERED_KEYS guard test. */
export function renderWorkItem(item: WorkItem, body: string, revision: number, carried: { created?: string; extra: string[] } = { extra: [] }): string {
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
  if (item.standing) lines.push(`standing: true`);
  if (item.archived) lines.push(`archived: true`);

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
  const json = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "\\u0027")}'`;
  if (item.loop) lines.push(`loop: ${json(storedLoop(item.loop))}`);
  if (item.loop?.model) lines.push(`loopModel: ${json(item.loop.model)}`);
  if (item.scheduledFor) lines.push(`scheduledFor: ${yamlStr(item.scheduledFor)}`);
  if (item.durationMinutes != null) lines.push(`durationMinutes: ${item.durationMinutes}`);

  lines.push(...carried.extra);
  const stamp = new Date().toISOString().slice(0, 10);
  lines.push(`created: ${carried.created ?? item.created ?? item.updated ?? stamp}`);
  lines.push(`updated: ${item.updated ?? item.created ?? stamp}`);
  lines.push(`revision: ${revision}`);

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

  return lines.join("\n") + "\n";
}

/**
 * The per-item `revision` counter of a work file's text: the integer in its frontmatter, 1 when the key is absent or not a
 * positive integer (a file written before revisions existed). Reads only the frontmatter block.
 */
export function parseWorkRevision(raw: string): number {
  const fm = /^---\n([\s\S]*?)\n---/.exec(raw)?.[1] ?? "";
  const m = /^revision:\s*(\d+)\s*$/m.exec(fm);
  const n = m ? Number(m[1]) : 1;
  return n >= 1 ? n : 1;
}

/**
 * The revision of every item in `events`: the number of distinct WRITES that touched it (F7-4). A write is the set of events sharing one `w`;
 * a line with no `w` (written before this) is a write of its own. A created item is at 1. Pure; the .md never enters.
 */
export function countWorkRevisions(events: readonly WorkEvent[]): Map<string, number> {
  const writes = new Map<string, Set<string>>();
  const created = new Set<string>();
  let anonymous = 0;
  for (const e of events) {
    const id = e.id as string;
    if (e.type === "work.created") created.add(id);
    let set = writes.get(id);
    if (!set) writes.set(id, (set = new Set()));
    set.add(e.w ?? `~${anonymous++}`);
  }
  // An item the ledger never created (a seed or legacy .md) stands at 1 before its first ledger write, so that write makes 2 and moves the ETag.
  return new Map([...writes].map(([id, set]) => [id, set.size + (created.has(id) ? 0 : 1)]));
}

/**
 * Revision of every item, folded from the ledger (cached with the parsed ledger). An item the ledger does not know (a seed or legacy .md
 * with no events) has no entry: callers read it as 1 until its first write. Inside an open transaction the pending events count too.
 */
export function readWorkRevisions(roots: KbRoots): Map<string, number> {
  if (txFor(roots)) return countWorkRevisions(readWorkLedger(roots));
  const file = workLedgerFile(roots);
  const events = readWorkLedgerFile(roots); // refreshes the cache entry (empty and uncached when there is no ledger)
  const hit = ledgerCache.get(file);
  if (!hit || !ledgerCacheOn) return countWorkRevisions(events);
  return (hit.revisions ??= countWorkRevisions(hit.events));
}

/** The ledger trace of a content write (Record lines, body, section): the .md holds the content, this line makes the write count in the revision. */
export function recordWorkContent(roots: KbRoots, id: WorkId, what: "record" | "body" | "section"): void {
  appendWorkLedger(roots, [{ type: "work.content", id, at: now(), what }]);
}

/**
 * The dirs already checked against the hub mirror during the render of ONE flush (undefined outside it). Module state is safe only because the render
 * is synchronous end to end: it is set and cleared (try/finally) inside `flushWorkTransaction`'s render, with no await between, so no other caller can observe it.
 */
let mirrorChecked: Set<string> | undefined;

/**
 * Writes the item's .md atomically. The `revision` frontmatter key is a rendered COPY of the ledger's count (F7-4): never read as input,
 * so a crash between the ledger append and this render leaves a stale copy that the next write or read overrides. `revision` is passed by
 * a caller that renders BEFORE its append (a content-only write); otherwise the ledger's count is used.
 */
export function commitWorkItem(roots: KbRoots, item: WorkItem, body: string = "", revision?: number): void {
  const open = txFor(roots);
  if (open) {
    open.bodies.set(item.id as string, body);
    return;
  }
  const dir = workDir(roots, item.domain as string);
  if (!mirrorChecked?.has(dir)) {
    assertNotHubMirror(dir);
    mirrorChecked?.add(dir);
  } // once per dir within one flush
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${item.id}.md`);
  let carried: { created?: string; extra: string[] } = { extra: [] };
  try {
    carried = carriedFrontmatter(readFileSync(path, "utf-8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; /* no file yet: nothing to carry */
  }
  atomicWrite(path, renderWorkItem(item, body, revision ?? readWorkRevisions(roots).get(item.id as string) ?? 1, carried));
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
const ledgerCache = new Map<string, { sig: string; events: WorkEvent[]; folded?: Map<WorkId, WorkItem>; revisions?: Map<string, number> }>();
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
  const open = txFor(roots);
  return open ? [...readWorkLedgerFile(roots), ...open.events] : readWorkLedgerFile(roots);
}

function readWorkLedgerFile(roots: KbRoots, copy = true): WorkEvent[] {
  const file = workLedgerFile(roots);
  const sig = ledgerSig(file);
  if (sig === undefined) {
    ledgerCache.delete(file);
    return [];
  }
  const hit = ledgerCacheOn ? ledgerCache.get(file) : undefined;
  if (hit && hit.sig === sig) return copy ? hit.events.slice() : hit.events;
  const events = parseLedgerFile(file);
  if (ledgerCacheOn) {
    if (ledgerCache.size > 64) ledgerCache.clear();
    ledgerCache.set(file, { sig, events });
  }
  return copy ? events.slice() : events;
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
  // One write id per call: its events are one write to the revision count. In a transaction the flush stamps the whole write instead.
  const w = txFor(roots) ? undefined : randomBytes(8).toString("hex");
  const valid = events.map((e) => {
    const stamped = { ...(attr ? Object.fromEntries(Object.entries(attr).filter(([, v]) => v !== undefined)) : {}), ...(w ? { w } : {}), ...e };
    const r = WorkEvent.safeParse(stamped);
    if (!r.success) {
      const issues = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new Error(`Invalid ${e.type} event for ${e.id} — ${issues}`);
    }
    return r.data;
  });
  const open = txFor(roots);
  if (open) {
    open.events.push(...valid);
    return;
  }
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
  // No ledger lock is held here (hubd's writer lock is the only cross-process guard, and other processes may append): the stat/append/stat sequence is NOT atomic,
  // so the guard below is the post-append size check (it grew by exactly our bytes), and the cached fold is extended only when that holds.
  if (before && preSig === before.sig) {
    const postSig = ledgerSig(file);
    // Only when nobody else wrote in between (size grew by exactly our bytes) and our lines start on a fresh line; else re-parse next read.
    if (!cleanEnd || !postSig || ledgerSize(file) !== preSize + Buffer.byteLength(payload)) {
      ledgerCache.delete(file);
      return;
    }
    const added: WorkEvent[] = [];
    for (const l of lines) {
      const p = parseWorkEvent(JSON.parse(l));
      if (p) added.push(p);
    }
    // The fold of the file before our lines plus these lines is the fold after: keep it warm instead of a full refold on the next read.
    if (postSig)
      ledgerCache.set(file, { sig: postSig, events: before.events.concat(added), ...(before.folded ? { folded: foldIncremental(added, before.folded) } : {}) });
    else ledgerCache.delete(file);
  }
}

// ── write transaction (in memory) ───────────────────────────────────────────

/**
 * A work write transaction: work-ops run against the real ledger PLUS the events they have appended so far and the bodies they
 * wrote, all held in memory. Nothing reaches the disk until `flushWorkTransaction`, so a failing op throws with the ledger and the
 * `.md` files untouched, and a batch is validated by folding it, not by copying the store. The hub runs it inside its write queue.
 */
export interface WorkTransaction {
  readonly roots: KbRoots;
  /** Validated, attribution-stamped events appended by the ops, in order. */
  readonly events: WorkEvent[];
  /** Item id -> the body its `.md` must hold after the flush (every item an op committed). */
  readonly bodies: Map<string, string>;
}
let openTx: WorkTransaction | undefined;
function txFor(roots: KbRoots): WorkTransaction | undefined {
  return openTx && workLedgerFile(openTx.roots) === workLedgerFile(roots) ? openTx : undefined;
}

/** Run a SYNCHRONOUS `fn` of work-ops in a transaction; returns its value and the pending writes. Nothing is written. Not reentrant. */
export function runWorkTransaction<T>(roots: KbRoots, fn: () => T): { value: T; tx: WorkTransaction } {
  if (openTx) throw new Error("runWorkTransaction: a transaction is already open");
  const tx: WorkTransaction = { roots, events: [], bodies: new Map() };
  openTx = tx;
  try {
    const value = fn();
    if (value && typeof (value as { then?: unknown }).then === "function") throw new Error("runWorkTransaction: fn must be synchronous");
    return { value, tx };
  } finally {
    openTx = undefined;
  }
}

/**
 * Appends the transaction's events; the fold the transaction already holds of (file + these events) becomes the fold of the new file state, so the render and the caller do not fold again.
 * The events-length guard is load-bearing: adoption is only correct if appendWorkLedger extended the cache by exactly events.length (a foreign append or a cache reset breaks that);
 * otherwise nothing is adopted and the next read re-parses.
 */
function appendAndAdoptFold(tx: WorkTransaction, events: WorkEvent[]): void {
  const file = workLedgerFile(tx.roots);
  const base = ledgerCacheOn ? ledgerCache.get(file)?.events : undefined;
  appendWorkLedger(tx.roots, events);
  const memo = txFolds.get(tx);
  const entry = ledgerCacheOn ? ledgerCache.get(file) : undefined;
  if (base && memo && entry && memo.base === base && memo.n === tx.events.length && entry.events.length === base.length + events.length)
    entry.folded = memo.state;
}

/**
 * Land a transaction: ONE ledger append of every event (the commit point), then the `.md` of every item the ops touched, rendered
 * from the folded state (its revision bumps once per item). A render failure after the append is returned in `renderError`, not
 * thrown: the ledger holds the whole batch and the next write to the item repairs the file.
 */
export function flushWorkTransaction(tx: WorkTransaction, hooks: { afterAppend?: () => void } = {}): { touched: string[]; renderError?: unknown } {
  const touched = new Set<string>([...tx.events.map((e) => e.id as string), ...tx.bodies.keys()]);
  const w = randomBytes(8).toString("hex");
  const events = tx.events.map((e) => (e.w ? e : { ...e, w }));
  // The revision each touched item will have once the events land: a pure count over the ledger plus this write.
  // Counted from the cached revisions of the file plus this one write (each touched item gains exactly one), not a recount of the whole ledger.
  const base = readWorkRevisions(tx.roots);
  const createdNow = new Set(events.filter((e) => e.type === "work.created").map((e) => e.id as string));
  const projected = new Map<string, number>();
  // Each distinct write id of an item counts once (events may carry their own `w`), exactly as countWorkRevisions does.
  const writesOf = new Map<string, Set<string>>();
  for (const e of events) {
    const id = e.id as string;
    let set = writesOf.get(id);
    if (!set) writesOf.set(id, (set = new Set()));
    set.add(e.w as string);
  }
  for (const [id, set] of writesOf) {
    const prev = base.get(id);
    projected.set(id, prev !== undefined ? prev + set.size : set.size + (createdNow.has(id) ? 0 : 1));
  }
  const render = (): void => {
    const state = peekWorkState(tx.roots);
    mirrorChecked = new Set();
    try {
      for (const id of touched) {
        const item = state.get(id as WorkId);
        if (!item) continue;
        const body = tx.bodies.get(id) ?? resolveWorkItem(tx.roots, item.domain as string, id)?.body ?? "";
        commitWorkItem(tx.roots, item, body, projected.get(id) ?? readWorkRevisions(tx.roots).get(id) ?? 1);
      }
    } finally {
      mirrorChecked = undefined;
    }
  };
  // A write of content only (Record lines, body, a section) renders FIRST: the content is the payload, the ledger line only counts it, so a crash
  // in between keeps the content (a retry is harmless: Record lines dedupe by id) and the ETag stays the old one. A render failure then fails the call.
  if (events.length > 0 && events.every((e) => e.type === "work.content")) {
    render();
    appendAndAdoptFold(tx, events);
    hooks.afterAppend?.();
    return { touched: [...touched] };
  }
  if (events.length > 0) appendAndAdoptFold(tx, events);
  let renderError: unknown;
  try {
    hooks.afterAppend?.();
    render();
  } catch (e) {
    renderError = e;
  }
  return { touched: [...touched], ...(renderError !== undefined ? { renderError } : {}) };
}

/** An item the caller may mutate: a shallow copy with its arrays copied (the memo's shared original is never handed out). */
export function copyWorkItem(item: WorkItem): WorkItem {
  const c: Record<string, unknown> = { ...item };
  for (const k of Object.keys(c)) if (Array.isArray(c[k])) c[k] = [...(c[k] as unknown[])];
  return c as unknown as WorkItem;
}

function copyState(state: ReadonlyMap<WorkId, WorkItem>): Map<WorkId, WorkItem> {
  const out = new Map<WorkId, WorkItem>();
  for (const [id, item] of state) out.set(id, copyWorkItem(item));
  return out;
}

/** Tests only: memoised items are shared, so freeze them to make a mutating caller throw. */
function freezeItem(item: WorkItem): void {
  for (const v of Object.values(item)) if (Array.isArray(v)) Object.freeze(v);
  Object.freeze(item);
}

/** An incremental fold: freeze (tests only) the items it created or replaced; the seed's items are already frozen. */
function foldIncremental(events: WorkEvent[], seed: ReadonlyMap<WorkId, WorkItem>): Map<WorkId, WorkItem> {
  const state = foldWork(events, seed);
  if (process.env.NODE_ENV === "test") for (const [id, item] of state) if (seed.get(id) !== item) freezeItem(item);
  return state;
}

/** Inside an open transaction the fold covers the file events plus the pending ones: memoised per transaction, valid while neither changed. */
const txFolds = new WeakMap<object, { n: number; base: WorkEvent[]; state: Map<WorkId, WorkItem> }>();

export function loadWorkState(roots: KbRoots): Map<WorkId, WorkItem> {
  return copyState(peekWorkState(roots));
}

/**
 * The same fold as loadWorkState WITHOUT the per-caller copy: the Map and its items are shared and MUST NOT be mutated or kept across a write.
 * For a caller that only looks an item up (a write op's guards, the feature-stage sync): a copy of every item per lookup is the cost of a large store.
 */
export function peekWorkState(roots: KbRoots): ReadonlyMap<WorkId, WorkItem> {
  const open = txFor(roots);
  if (open) {
    // Inside a transaction: the fold of the file events is memoised once; each op's appended events fold on top of it (never a full refold per op).
    const fileEvents = readWorkLedgerFile(roots, false);
    const entry = ledgerCacheOn ? ledgerCache.get(workLedgerFile(roots)) : undefined;
    const memo = txFolds.get(open);
    if (memo && entry && memo.base === entry.events) {
      if (memo.n === open.events.length) return memo.state;
      if (memo.n < open.events.length) {
        const state = foldIncremental(open.events.slice(memo.n), memo.state);
        txFolds.set(open, { n: open.events.length, base: entry.events, state });
        return state;
      }
    }
    if (open.events.length === 0 && entry?.folded) return entry.folded;
    foldCount++;
    const state = foldWork([...fileEvents, ...open.events]);
    if (process.env.NODE_ENV === "test") for (const item of state.values()) freezeItem(item);
    if (entry) {
      txFolds.set(open, { n: open.events.length, base: entry.events, state });
      if (open.events.length === 0) entry.folded = state;
    }
    return state;
  }
  const events = readWorkLedger(roots);
  const entry = ledgerCacheOn ? ledgerCache.get(workLedgerFile(roots)) : undefined;
  if (entry?.folded) return entry.folded;
  foldCount++;
  const state = foldWork(events);
  if (process.env.NODE_ENV === "test") for (const item of state.values()) freezeItem(item);
  if (entry) entry.folded = state;
  return state;
}
