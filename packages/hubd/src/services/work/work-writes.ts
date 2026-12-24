/**
 * Work writes for hubd, ported from the old agent server's Work API router (deleted in F18) onto the kb work-ops, in-process.
 *
 * - A PATCH request (one op, or a batch `{ops:[...]}`) is normalised into a list of ops (`normalisePatch`) and applied by ONE
 *   function (`applyBatch`) that the server runs under the write queue. A batch is all-or-nothing: every op runs against an in-memory
 *   fold, and the ledger is appended once (one appendFileSync) only when every op succeeded; no scratch copy.
 * - `body` and `section` ops append NO ledger event (they rewrite the .md body only), so they neither bump `updated` nor fire a
 *   work.changed event. Known gap, tracked as a follow-up; no new event type is added here.
 * - The write queue serialises every mutation in this process (hubd also holds the work-writer lock across processes).
 * - Guard failures thrown by work-ops are mapped to protocol error codes (`mapWorkError`); messages carry no absolute paths.
 */
import { isCompleteStage, roleOfWorkKind } from "@wolfpack/kb-core";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join, relative, isAbsolute } from "node:path";
import {
  peekWorkState,
  appendWorkLedger,
  runWorkTransaction,
  flushWorkTransaction,
  withLedgerAttribution,
  type LedgerAttribution,
  assignWork,
  commitWorkItem,
  createWork,
  deleteWork,
  graduateWork,
  linkWork,
  loadWorkState,
  moveWork,
  resolveWorkItem,
  retitleWork,
  scheduleWork,
  setCriteria,
  setStanding,
  setLoop,
  stageWork,
  archiveWork,
  recordWorkContent,
  unlinkWork,
  type CreateWorkInput,
} from "@wolfpack/kb-store/client";
import type { WorkId } from "@wolfpack/kb-core";
import {
  now,
  workDir,
  workLedgerFile,
  assertSectionText as assertSectionTextRaw,
  replaceSection as replaceSectionRaw,
  SectionTextError,
  type KbRoots,
  type SectionName,
} from "@wolfpack/kb-store/shared";
import { HubError } from "../../server/errors.js";
import { archiveFolded, dropRecordArchive } from "./record-archive.js";
import { createSyncFilePort } from "../../ports/sync-files.js";
import {
  DEFAULT_WORKSPACE_SHAPE,
  LOG_FULL,
  foldRecord,
  recordFullLimitMessage,
  recordLimits,
  recordOverLimit,
  startPlan,
  type WorkspaceShape,
  type Actor,
  type CreateWorkRequest,
  type V1ErrorCode,
  type PatchWorkOp,
  type PatchWorkRequest,
  type RecordLimits,
} from "@wolfpack/protocol";

/** One ledger line appended by a write, as parsed JSON (the WorkEvent shape; opaque here). */
export type LedgerEvent = Record<string, unknown> & { type: string; id: string };

export type WorkOp =
  | { op: "stage"; to: string }
  /** Set the archived flag (F6-11). The wire still takes `stage: "archived"`; it maps here. */
  | { op: "archive" }
  | { op: "note"; text: string }
  | { op: "title"; title: string }
  | { op: "successCriteria"; text: string }
  | { op: "assign"; to: string }
  | { op: "moveTo"; partOf: string | null }
  | { op: "link"; rel: string; target: string }
  | { op: "unlink"; rel: string; target: string }
  | { op: "body"; text: string }
  | { op: "section"; name: SectionName; text: string }
  | { op: "standing"; value: boolean }
  | { op: "loop"; loop: unknown | null }
  | { op: "recordAppend"; lines: RecordLine[]; group?: string }
  | { op: "schedule"; scheduledFor: string | null; durationMinutes?: number };
// `schedule: {at, minutes}` (ISO with zone) and `schedule: null` fold to this op. The legacy {scheduledFor, durationMinutes} body is a 400.

export interface RecordLine {
  at: string;
  src: string;
  kind: string;
  text: string;
  ids: string[];
}
/**
 * Record limits are workspace settings (`record` in the shape, per-kind override; F7-5). The hub registers one resolver per roots object
 * (`setRecordLimitsProvider`); with none (a bare roots in a unit test) the defaults apply. The defaults are `RECORD_DEFAULTS` in @wolfpack/work.
 */
const limitProviders = new WeakMap<KbRoots, (domain: string, kind: string) => RecordLimits>();
export function setRecordLimitsProvider(roots: KbRoots, fn: (domain: string, kind: string) => RecordLimits): void {
  limitProviders.set(roots, fn);
}
function recordLimitsFor(roots: KbRoots, domain: string, kind: string): RecordLimits {
  return limitProviders.get(roots)?.(domain, kind) ?? recordLimits(DEFAULT_WORKSPACE_SHAPE, kind);
}
/** Structural bounds for the early (pre-queue) check of a line: the real limits are applied inside the write, per workspace. */
const EARLY_LIMITS: RecordLimits = { lineMax: 10_000, linesPerCall: 1_000, totalMax: Number.MAX_SAFE_INTEGER };
const RECORD_GROUPS = ["Decisions", "Changes", "Findings", "Problems & fixes"] as const;

/** The stored line: `- HH:MM [src·kind] text <!-- src:id1,id2 -->` (HH:MM is the UTC time of `at`). */
function recordLineText(l: RecordLine, limits: RecordLimits = EARLY_LIMITS): string {
  const m = /T(\d\d:\d\d)/.exec(l.at);
  if (!m) throw new HubError("invalid_request", "recordAppend line: at must be an ISO timestamp");
  if (/[\r\n]/.test(l.text) || l.text.length > limits.lineMax)
    throw new HubError("invalid_request", `recordAppend line: text must be one line of at most ${limits.lineMax} characters`);
  if (l.text.includes("<!--") || l.text.includes("-->")) throw new HubError("invalid_request", "recordAppend line: text must not contain comment markers");
  if (/[\s\]\u00b7<>]/.test(l.src)) throw new HubError("invalid_request", "recordAppend line: src must be a plain label");
  if (l.ids.some((i) => !/^[^\s,<>]+$/.test(i))) throw new HubError("invalid_request", "recordAppend line: ids must be plain tokens");
  assertSectionText(l.text);
  return `- ${m[1]} [${l.src}\u00b7${l.kind}] ${l.text.trim()}${l.ids.length ? ` <!-- src:${l.ids.join(",")} -->` : ""}`;
}

/** The `## Record` section text of a body ("" when absent): from the heading to the next H1/H2. */
function recordSectionText(body: string): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^ {0,3}##[ \t]+Record[ \t]*$/.test(l));
  if (start < 0) return "";
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++)
    if (/^ {0,3}#{1,2}(?:[ \t]|$)/.test(lines[i]!)) {
      end = i;
      break;
    }
  return lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
}

/**
 * Append lines to the Record of `body` (pure). Skips a line whose ids are all already in the Record. Returns the new body and how many lines
 * were added; throws `log_full` (409) when the Record would pass the cap, `invalid_request` for bad lines or an unknown group.
 */
export function appendRecordLines(
  body: string,
  kind: string,
  lines: RecordLine[],
  group?: string,
  limits: RecordLimits = recordLimits(DEFAULT_WORKSPACE_SHAPE, kind),
): { body: string; added: number; dropped?: string[] } {
  if (lines.length > limits.linesPerCall) throw new HubError("invalid_request", `recordAppend takes at most ${limits.linesPerCall} lines per call`);
  if (group !== undefined && !(RECORD_GROUPS as readonly string[]).includes(group))
    throw new HubError("invalid_request", `group must be one of ${RECORD_GROUPS.join(", ")}`);
  const stored = lines.map((l) => ({ l, text: recordLineText(l, limits) }));
  let rec = recordSectionText(body);
  const seen = new Set<string>();
  for (const m of rec.matchAll(/<!-- src:([^>]*?) -->/g)) for (const i of m[1]!.split(",")) seen.add(i);
  const fresh: string[] = [];
  for (const { l, text } of stored) {
    if (l.ids.length && l.ids.every((i) => seen.has(i))) continue;
    l.ids.forEach((i) => seen.add(i));
    fresh.push(text);
  }
  if (fresh.length === 0) return { body, added: 0 };
  // Auto-fold (work-wolfpack-9UtZoUZ): make room by folding the oldest bullets; an append that cannot fit even so falls to log_full below.
  const folded = foldRecord(rec, fresh.join("\n"), limits.totalMax);
  rec = folded.record;
  if (group && roleOfWorkKind(kind) === "deliverable") {
    const rl = rec ? rec.split("\n") : [];
    const h = rl.findIndex((x) => x.trim() === `### ${group}`);
    if (h < 0) rl.push(...(rl.length ? [""] : []), `### ${group}`, "", ...fresh);
    else {
      let end = rl.length;
      for (let i = h + 1; i < rl.length; i++)
        if (/^### /.test(rl[i]!)) {
          end = i;
          break;
        }
      let at = end;
      while (at > h + 1 && rl[at - 1]!.trim() === "") at--;
      rl.splice(at, 0, ...fresh);
    }
    rec = rl.join("\n");
  } else rec = rec ? `${rec}\n${fresh.join("\n")}` : fresh.join("\n");
  if (recordOverLimit(rec, limits.totalMax)) throw new HubError("conflict", recordFullLimitMessage(rec, limits.totalMax), { code: LOG_FULL });
  return { body: replaceSection(body, "record", rec), added: fresh.length, ...(folded.dropped.length ? { dropped: folded.dropped } : {}) };
}

/** The only section name the Record writer sends, matched exactly (case and spacing): the heading `## Record`. */
const RECORD_SECTION_NAME = "Record";

/** Ops only an operator may issue: whole-body replace and direct assignee writes. A non-operator gets 403 `forbidden`. */
export function isOwnerOnlyOp(op: WorkOp): boolean {
  return op.op === "body" || op.op === "assign" || op.op === "loop";
}
export const LOOP_OWNER_ONLY_MESSAGE = "loop settings can only be changed by the owner from the console";
const MIXED_OWNER_ONLY_MESSAGE = "loop settings, the body and the assignee can only be changed by the owner from the console";

/** The owner-only gate for one item's ops: null when any actor may write them; else the 403 message. On a loop item a schedule edit is owner-only too. */
export function ownerOnlyGate(ops: WorkOp[], itemHasLoop: boolean): { message?: string } | null {
  const loopish = ops.some((o) => o.op === "loop") || (itemHasLoop && ops.some((o) => o.op === "schedule"));
  if (!loopish && !ops.some(isOwnerOnlyOp)) return null;
  if (!loopish) return {};
  return { message: ops.some((o) => o.op === "body" || o.op === "assign") ? MIXED_OWNER_ONLY_MESSAGE : LOOP_OWNER_ONLY_MESSAGE };
}
/** The kb section helpers (shared with the sandbox Work API) with their refusals turned into the hub's `invalid_request`. */
const asHubError = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof SectionTextError) throw new HubError("invalid_request", e.message);
    throw e;
  }
};
export const assertSectionText = (text: string): void => asHubError(() => assertSectionTextRaw(text));
export const replaceSection = (body: string, name: SectionName, text: string): string => asHubError(() => replaceSectionRaw(body, name, text));

/** PATCH body -> ops. A single-op body has exactly one field; a batch is `{ ops: [...] }`, each element a single-field op. */
/** The wire value that archives: archived is a flag now, but `PATCH { stage: "archived" }` stays the call that sets it (routes are F7's). */
const ARCHIVE_WIRE_STAGE = "archived";

export function normalisePatch(b: PatchWorkRequest): WorkOp[] {
  if ("ops" in b) {
    const ops = b.ops.flatMap(normaliseOne);
    assertNotMixed(ops);
    return ops;
  }
  return normaliseOne(b);
}

function normaliseOne(b: PatchWorkOp): WorkOp[] {
  const ops: WorkOp[] = [];
  const nonEmpty = (name: string, v: string): string => {
    if (!v.trim()) throw new HubError("invalid_request", `${name} must not be empty`);
    return v;
  };
  if (b.op !== undefined || b.lines !== undefined || b.group !== undefined) {
    if (b.op !== "recordAppend" || b.lines === undefined) throw new HubError("invalid_request", 'recordAppend needs op: "recordAppend" and lines');
    if (Object.keys(b).some((k) => k !== "op" && k !== "lines" && k !== "group")) throw new HubError("invalid_request", "one field per op");
    if (b.lines.length > EARLY_LIMITS.linesPerCall)
      throw new HubError("invalid_request", `recordAppend takes at most ${EARLY_LIMITS.linesPerCall} lines per call`);
    b.lines.forEach((l) => recordLineText(l)); // validate now: a bad line is a 400 before the queue
    return [{ op: "recordAppend", lines: b.lines, group: b.group }];
  }
  if (b.stage !== undefined) {
    const to = nonEmpty("stage", b.stage);
    ops.push(to === ARCHIVE_WIRE_STAGE ? { op: "archive" } : { op: "stage", to });
  }
  if (b.note !== undefined) ops.push({ op: "note", text: nonEmpty("note", b.note) });
  if (b.title !== undefined) ops.push({ op: "title", title: nonEmpty("title", b.title) });
  if (b.successCriteria !== undefined) ops.push({ op: "successCriteria", text: b.successCriteria });
  if (b.assignee !== undefined) ops.push({ op: "assign", to: nonEmpty("assignee", b.assignee) });
  if (b.moveTo !== undefined) ops.push({ op: "moveTo", partOf: b.moveTo });
  if (b.link !== undefined) ops.push({ op: "link", rel: b.link.rel, target: b.link.target });
  if (b.unlink !== undefined) ops.push({ op: "unlink", rel: b.unlink.rel, target: b.unlink.target });
  if (b.body !== undefined) ops.push({ op: "body", text: b.body });
  if (b.standing !== undefined) ops.push({ op: "standing", value: b.standing });
  if (b.loop !== undefined) ops.push({ op: "loop", loop: b.loop });
  if (b.section !== undefined) {
    // The Record is addressed only by its exact name; "plan" / "notes" keep their forgiving match.
    const isRecord = b.section.name === RECORD_SECTION_NAME;
    const lower = b.section.name.trim().toLowerCase();
    const name: SectionName | undefined = isRecord ? "record" : lower === "plan" || lower === "notes" ? lower : undefined;
    if (!name) throw new HubError("invalid_request", `section must be "plan", "notes" or "Record"`);
    assertSectionText(b.section.text); // a heading in the text would restructure the body (or forge the generated Log)
    ops.push({ op: "section", name, text: b.section.text });
  }
  if (b.schedule !== undefined) {
    const s = b.schedule;
    if (s === null) ops.push({ op: "schedule", scheduledFor: null });
    else if ("at" in s) ops.push({ op: "schedule", scheduledFor: s.at, durationMinutes: s.minutes ?? undefined });
    else
      throw new HubError(
        "invalid_request",
        "schedule must be {at, minutes} (ISO 8601 with a zone) or null; {scheduledFor, durationMinutes} is no longer accepted",
      );
  }
  if (ops.length === 0) {
    throw new HubError(
      "invalid_request",
      "no recognized update field. Use: stage, note, title, successCriteria, assignee, moveTo, link, unlink, body, section, schedule, standing, loop",
    );
  }
  if (ops.length > 1) throw new HubError("invalid_request", "one field per op");
  return ops;
}

/** `body` / `section` ops rewrite the .md only (no ledger event); every other op appends to the ledger. */
function isContentOp(op: WorkOp): boolean {
  return op.op === "body" || op.op === "section" || op.op === "recordAppend";
}

/**
 * A batch is either all ledger ops (staged, one ledger append) or all content ops (one atomic .md write). Mixing them could lose
 * the content edit if the process died after the ledger append, so it is refused outright.
 */
function assertNotMixed(ops: WorkOp[]): void {
  if (ops.length > 1 && ops.some(isContentOp) && ops.some((o) => !isContentOp(o))) {
    throw new HubError("invalid_request", "section/body ops can't be combined with ledger ops in one batch; send them separately");
  }
}

/**
 * A content-only batch (Record lines, body, section) may touch ONE item. Its .md write is the payload and the ledger line only counts it, so
 * several items would need several file writes with no common commit point: a failure halfway would leave some applied. One item is atomic.
 */
function assertContentOneItem(entries: BatchEntry[]): void {
  const content = entries.filter((e) => e.ops.some(isContentOp));
  if (entries.length > 1 && content.length > 0 && entries.every((e) => e.ops.every(isContentOp))) {
    throw new HubError("invalid_request", "a batch of Record, body or section writes can touch one item; send one request per item");
  }
}

type Item = ReturnType<typeof createWork>["item"];

/** TEST SEAM (failure injection): a throw at a hook simulates a failure at that point. */
export interface ApplyHooks {
  /** After every op ran against the in-memory fold, before anything touches the disk. */
  afterStaged?: () => void;
  /** After the single ledger append, before the .md files are rendered. */
  afterAppend?: () => void;
  /** Where the final fold happens, after the render; a throw simulates the fold failing after the append. */
  beforeResult?: () => void;
}

/** One item's ops inside a batch. */
export interface BatchEntry {
  id: string;
  ops: WorkOp[];
}

/**
 * Apply the ops of one or several items, in order, all or nothing. MUST be called inside the write queue (hubd is the sole ledger writer).
 *
 * Every op runs through the kb work-ops against an IN-MEMORY transaction (`runWorkTransaction`): they read the real ledger plus the
 * events earlier ops appended, so each op is validated against the fold of everything before it, and a failing op throws with the ledger
 * and the .md files untouched. Nothing is copied and no scratch directory exists. Only when every op succeeded is the new ledger content
 * appended to the real ledger with ONE appendFileSync (the commit point), then the .md of every touched item is rendered from the folded
 * state (its `revision` bumps once per item per batch). A crash before the append leaves nothing; after it, the ledger (the source of
 * truth) holds the whole batch and a stale .md is re-rendered by the next write to that item.
 * Once the append succeeded the batch IS committed: a render failure afterwards is logged and the call still succeeds (the .md is derived).
 * A batch of only content ops (`body` / `section` / `recordAppend`) touches one item, renders the .md first and appends its `work.content`
 * trace second (see flushWorkTransaction): the render failing fails the call. Content ops and ledger ops are not mixed (assertNotMixed): the content
 * lives only in the .md, so no single write could commit both (decision 0065). The trace makes the write count in the revision and fire events.
 * WRITES: probe file in the items' work dirs; ledger append (batch appended once); re-render of the touched items' .md files.
 */
export function applyBatch(roots: KbRoots, entries: BatchEntry[], hooks: ApplyHooks = {}, opts: ApplyOptions = {}): Item[] {
  assertNotMixed(entries.flatMap((e) => e.ops));
  assertContentOneItem(entries);
  probeItemDomains(
    roots,
    entries.map((e) => e.id),
  );
  const { value: staged, tx } = runWorkTransaction(roots, () =>
    entries.map((e) => {
      if (!peekWorkState(roots).get(e.id as never)) throw new HubError("not_found", `work item ${e.id} not found`);
      return applyOpsUnchecked(roots, e.id, e.ops, opts);
    }),
  );
  hooks.afterStaged?.();
  const { renderError } = flushWorkTransaction(tx, { afterAppend: hooks.afterAppend });
  if (renderError !== undefined) {
    if (tx.events.length === 0) throw renderError; // a content-only write: the .md IS the write
    console.error("hubd: batch committed to the ledger but rendering the .md failed (next write repairs it):", renderError);
  }
  // The batch is committed; a failing fold must not turn it into a 500. Fall back to the item the staged run produced.
  try {
    hooks.beforeResult?.();
    const state = loadWorkState(roots);
    return entries.map((e, i) => state.get(e.id as never) ?? staged[i]!);
  } catch (e) {
    console.error("hubd: batch committed but the final fold failed; answering with the staged items:", e);
    return staged;
  }
}

/** One item's ops, atomically (a batch of one). */
export function applyOps(roots: KbRoots, id: string, ops: WorkOp[], hooks: ApplyHooks = {}, opts: ApplyOptions = {}): Item {
  return applyBatch(roots, [{ id, ops }], hooks, opts)[0]!;
}

/** Who is applying the ops: a worker's wolf (`holder`) cascades a feature assign only to the children it holds; unset (the owner) cascades to all open children. */
export interface ApplyOptions {
  holder?: string;
  /** Out: `count` is raised by the number of Record lines a recordAppend actually added (0 for a replay). */
  recordAdded?: { count: number };
  /** The clock for the archive's fold stamp (tests). */
  now?: () => Date;
}

/** The one Record write path (recordAppend and note): closed once archived, limits from the workspace, a line skipped only when all its ids are present, a revision bump when anything was added. */
function appendToRecord(roots: KbRoots, cur: Item, lines: RecordLine[], group: string | undefined, opts: ApplyOptions): Item {
  if (cur.archived === true) throw new HubError("conflict", "item is archived; its Record is closed", { code: RECORD_CLOSED });
  const kind = String(cur.kind);
  const r = appendRecordLines(
    resolveWorkItem(roots, cur.domain as string, cur.id as string)?.body ?? "",
    kind,
    lines,
    group,
    recordLimitsFor(roots, String(cur.domain), kind),
  );
  if (opts.recordAdded) opts.recordAdded.count += r.added;
  if (r.added > 0) {
    if (r.dropped) archiveFolded(roots, String(cur.id), r.dropped, (opts.now ?? (() => new Date()))()); // before the commit: a failed archive write aborts the write
    commitWorkItem(roots, cur, r.body);
    recordWorkContent(roots, cur.id as WorkId, "record"); // the ledger trace that counts the write in the revision
  }
  return cur;
}

/** A fingerprint of an item's Record section as stored now (sha-256, hex): what a graduation preview compares to before it replaces the Record. An item without a Record hashes the empty text. */
export function workRecordHash(roots: KbRoots, itemId: string): string | undefined {
  const domain = /^work-([a-z0-9]+)-/.exec(itemId)?.[1];
  const body = domain ? resolveWorkItem(roots, domain, itemId)?.body : undefined;
  return body === undefined ? undefined : createHash("sha256").update(recordSectionText(body)).digest("hex");
}

export type RecordReplaceOutcome = { applied: true } | { applied: false; reason: "changed" | "archived" | "not_found" | "invalid" };

/**
 * The only hub-side path that rewrites a Record (everything else appends; the wolf's own final pass writes its Record with setRecord): the graduation tidy's guarded replace (F9d, decision 0085). Inside the write queue.
 * The Record as stored now must hash to `expectedHash` (the hash the preview took); if anything was appended since, nothing is written and the
 * outcome says `changed`, so no line is ever lost. `section` is the tidied `## Record` section (heading included) that the tidy produced.
 */
export function replaceRecordIfUnchanged(roots: KbRoots, itemId: string, expectedHash: string, section: string): RecordReplaceOutcome {
  const cur = loadWorkState(roots).get(itemId as never);
  if (!cur) return { applied: false, reason: "not_found" };
  if (cur.archived === true) return { applied: false, reason: "archived" };
  if (workRecordHash(roots, itemId) !== expectedHash) return { applied: false, reason: "changed" };
  const text = section.replace(/^[ \t]*##[ \t]+Record[ \t]*\r?\n/, "").trim();
  if (!text || /^[ \t]*#{1,2}[ \t]/m.test(text)) return { applied: false, reason: "invalid" };
  const body = resolveWorkItem(roots, cur.domain as string, itemId)?.body ?? "";
  commitWorkItem(roots, cur, replaceSection(body, "record", text));
  recordWorkContent(roots, cur.id as WorkId, "record");
  return { applied: true };
}

function applyOpsUnchecked(roots: KbRoots, id: string, ops: WorkOp[], opts: ApplyOptions = {}): Item {
  let item: Item | undefined;
  for (const o of ops) {
    switch (o.op) {
      case "stage":
        item = stageWork(roots, id, o.to, opts.holder === undefined ? { id: "owner", owner: true } : { id: opts.holder, owner: false }).item;
        break;
      case "archive":
        item = archiveWork(roots, id).item;
        break;
      case "note": {
        // F7-4/F7-5: a note is a Record line through the same path as recordAppend (same limits, same closed-Record refusal, revision bump). One line, no ids (never deduped), clipped to the line limit.
        const cur = loadWorkState(roots).get(id as never);
        if (!cur) throw new HubError("not_found", `work item ${id} not found`);
        const lineMax = recordLimitsFor(roots, String(cur.domain), String(cur.kind)).lineMax;
        const text = o.text
          .replace(/<!--|-->/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        // Never clip silently (work-wolfpack-Q1w21i6): a note over the limit is refused so the writer can shorten or split it.
        if (text.length > lineMax)
          throw new HubError(
            "invalid_request",
            `note is ${text.length} characters; a note may be at most ${lineMax} characters (the Record line limit). Shorten it or split it into several notes.`,
          );
        item = appendToRecord(roots, cur, [{ at: new Date().toISOString(), src: "hub", kind: "note", text, ids: [] }], undefined, opts);
        break;
      }
      case "title":
        item = retitleWork(roots, id, o.title).item;
        break;
      case "successCriteria":
        item = setCriteria(roots, id, o.text).item;
        break;
      case "assign": {
        const before = loadWorkState(roots);
        const self = before.get(id as never);
        // One snapshot of the open children, taken before any write: the actor's shortcut covers only those it may change.
        const kids =
          self && roleOfWorkKind(self.kind) === "deliverable"
            ? [...before.values()].filter(
                (c) =>
                  c.partOf === id &&
                  roleOfWorkKind(c.kind) === "unit" &&
                  !c.archived &&
                  !isCompleteStage(String(c.stage)) &&
                  c.assignee !== o.to &&
                  (opts.holder === undefined || c.assignee === opts.holder),
              )
            : [];
        item = assignWork(roots, id, o.to).item;
        // Each child gets its own logged event, in the same (staged) write.
        for (const c of kids) assignWork(roots, c.id as string, o.to);
        if (kids.length) item = loadWorkState(roots).get(id as never) ?? item;
        break;
      }
      case "moveTo":
        item = moveWork(roots, id, o.partOf).item;
        break;
      case "link":
        item = linkWork(roots, id, o.rel, o.target).item;
        break;
      case "unlink":
        item = unlinkWork(roots, id, o.rel, o.target).item;
        break;
      case "standing":
        item = setStanding(roots, id, o.value).item;
        break;
      case "loop":
        item = setLoop(roots, id, o.loop).item;
        break;
      case "schedule":
        item = scheduleWork(roots, id, { scheduledFor: o.scheduledFor, durationMinutes: o.durationMinutes }).item;
        break;
      case "body": {
        const cur = loadWorkState(roots).get(id as never);
        if (!cur) throw new HubError("not_found", `work item ${id} not found`);
        commitWorkItem(roots, cur, o.text);
        recordWorkContent(roots, cur.id as WorkId, "body");
        item = cur;
        break;
      }
      case "recordAppend": {
        const cur = loadWorkState(roots).get(id as never);
        if (!cur) throw new HubError("not_found", `work item ${id} not found`);
        item = appendToRecord(roots, cur, o.lines, o.group, opts);
        break;
      }
      case "section": {
        const cur = loadWorkState(roots).get(id as never);
        if (!cur) throw new HubError("not_found", `work item ${id} not found`);
        const body = resolveWorkItem(roots, cur.domain as string, id)?.body ?? "";
        commitWorkItem(roots, cur, replaceSection(body, o.name, o.text));
        recordWorkContent(roots, cur.id as WorkId, "section");
        item = cur;
        break;
      }
    }
  }
  if (!item) throw new HubError("not_found", `work item ${id} not found`);
  return item;
}

/** Re-render the .md from the folded state. The ledger is the truth: if the file cannot be resolved, skip and log. */
function commitFolded(roots: KbRoots, item: Item): void {
  const resolved = resolveWorkItem(roots, item.domain as string, item.id as string);
  if (!resolved) {
    console.error(`hubd: no work file for ${item.id}; skipped the .md commit (ledger is the truth)`);
    return;
  }
  commitWorkItem(roots, item, resolved.body);
}

/**
 * Claim and unclaim are LEDGER-FIRST: the ledger event is the truth and the .md is a derived view ("the next write to that item
 * repairs it"). A filesystem failure while re-rendering it (EROFS on a read-only store, ENOSPC...) is therefore logged, not fatal:
 * claims must keep working, and releasing a disconnected wolf's claims must succeed, on a read-only store. No probe for these ops.
 */
const loggedStaleMd = new Set<string>(); // once per item per process: a read-only store would otherwise log on every claim
function commitFoldedBestEffort(roots: KbRoots, item: Item): void {
  try {
    commitFolded(roots, item);
  } catch (e) {
    if (typeof (e as NodeJS.ErrnoException)?.code !== "string") throw e; // only filesystem errors are tolerated
    if (loggedStaleMd.has(item.id as string)) return;
    loggedStaleMd.add(item.id as string);
    console.error(
      `hubd: ${item.id}: ledger updated but the .md could not be re-rendered (${(e as NodeJS.ErrnoException).code}); it is repaired by the next write to the item`,
    );
  }
}

/**
 * Hold = start (PUT /v1/work/:id/hold, F7-5): the ASSIGNEE begins work on a unit. It goes through the placement rules and the transition rules
 * (startPlan in @wolfpack/work) and moves the item from a ready-phase stage to an active-phase one. It NEVER sets an assignee or a holder: a wolf
 * that is not the assignee is refused with `forbidden` (`details.code: "not_assignee"`) and the caller files an assign request (the owner decides).
 * Already active: a no-op. `release` (DELETE) is the same assignee check and changes nothing: nothing is held any more.
 * MUST run inside the write queue.
 * WRITES: one ledger append (work.staged); then best-effort re-render of <domain>/work/<id>.md. No probe.
 */
export const NOT_ASSIGNEE = "not_assignee";

/** The stage a start would move the item to now, or undefined when it would write nothing or be refused. A conflict card queues it as a stage patch. */
export function holdTarget(roots: KbRoots, id: string, shape: WorkspaceShape): string | undefined {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) return undefined;
  const parent = item.partOf ? (items.get(item.partOf) ?? null) : null;
  const plan = startPlan(shape, item as never, parent as never, String(item.assignee ?? ""), ((pid: string) => items.get(pid as WorkId)) as never);
  return plan.ok ? (plan.to as string | undefined) : undefined;
}
export function holdItem(roots: KbRoots, id: string, wolf: string, shape: WorkspaceShape, release = false): Item {
  const items = loadWorkState(roots);
  const item = items.get(id as WorkId);
  if (!item) throw new HubError("not_found", `work item ${id} not found`);
  if (String(item.assignee ?? "") !== wolf) {
    throw new HubError(
      "forbidden",
      `${id} is assigned to ${String(item.assignee ?? "") || "nobody"}; only the assignee can ${release ? "release" : "start"} it. Ask the owner to assign it to ${wolf}`,
      { code: NOT_ASSIGNEE },
    );
  }
  if (release) return item;
  const parent = item.partOf ? (items.get(item.partOf) ?? null) : null;
  const plan = startPlan(shape, item as never, parent as never, wolf, ((pid: string) => items.get(pid as WorkId)) as never);
  if (!plan.ok) throw new HubError(plan.code === "not_ready" ? "not_ready" : "invalid_request", plan.message);
  if (!plan.to) return item;
  appendWorkLedger(roots, [{ type: "work.staged", id: item.id, at: now(), to: plan.to as Item["stage"] }]);
  const updated = loadWorkState(roots).get(item.id)!;
  commitFoldedBestEffort(roots, updated);
  return updated;
}

/**
 * WRITES: probe file in <domain>/work; ledger append (work.created [+ standing]); <domain>/work/<id>.md (+ parent's .md via feature stage sync).
 */
export function createItem(roots: KbRoots, req: CreateWorkRequest) {
  probeWorkStore(roots, req.domain);
  // The schema validates `kind` as an enum; `stage` is a free string here and is validated by the ledger event schema.
  const r = createWork(roots, req as CreateWorkInput);
  return { id: r.id as string, item: r.item };
}

/**
 * WRITES: probe file in each affected domain's work dir; ledger append (work.deleted per item of the subtree); unlinks each item's .md.
 */
export function deleteItem(roots: KbRoots, id: string): string[] {
  probeItemDomains(roots, [id], true);
  const ids = deleteWork(roots, id).items.map((i) => i.id as string);
  for (const i of ids) dropRecordArchive(roots, i);
  return ids;
}
/**
 * Graduation = the agent route's behaviour: mark the item graduated on the ledger. There is no LLM/distill step in that route.
 * WRITES: probe file; ledger append (work.graduated); re-render of <domain>/work/<id>.md.
 */
export function graduateItem(roots: KbRoots, id: string) {
  probeItemDomains(roots, [id]);
  return graduateWork(roots, id).item; // the Record archive is dropped only by the preview-based confirm route, which consumed it
}

/**
 * The whitelist of kb work-ops guard messages hubd maps to protocol codes. Every pattern is anchored. Anything unmatched is an
 * `engine_error` with a generic message (detail logged server-side). kb work-ops error types are deliberately NOT changed (my-hub
 * runs that code), so a reworded guard message fails the per-message tests in hubd-writes.test.ts instead of silently degrading.
 */
export const GUARD_MESSAGES: readonly { name: string; re: RegExp; code: V1ErrorCode }[] = [
  { name: "not found", re: /^work item \S+ not found$/, code: "not_found" },
  { name: "unknown parent", re: /^parent work item \S+ not found$/, code: "invalid_request" },
  { name: "placement (create/move)", re: /^Cannot (?:create|move) "[\s\S]*": [\s\S]+$/, code: "invalid_request" },
  { name: "own parent", re: /^an item cannot be its own parent$/, code: "invalid_request" },
  { name: "standing (non-initiative)", re: /^[\s\S]+ is an? \w+; only an initiative can be standing$/, code: "invalid_request" },
  { name: "invalid loop", re: /^Invalid loop: [\s\S]+$/, code: "invalid_request" },
  { name: "dependency scope/cycle", re: /^Cannot add dependency: [\s\S]+$/, code: "invalid_request" },
  { name: "unsupported link rel", re: /^work items only link to each other \([\s\S]*\); "[\s\S]*" is not supported$/, code: "invalid_request" },
  { name: "invalid event", re: /^Invalid work\.[a-z]+ event for \S+ \u2014 [\s\S]+$/, code: "invalid_request" },
  { name: "not advanceable (criteria)", re: /^\w+ \S+ needs a success_criteria before advancing past "[^"]+"$/, code: "not_ready" },
  { name: "stage outside the table", re: /^"[^"]+" is not a stage of this workspace$/, code: "invalid_request" },
  { name: "stage not allowed for the kind", re: /^an? \w+ cannot be in stage "[^"]+" \(allowed: [^)]+\)$/, code: "invalid_request" },
  { name: "waiting exits to the prior stage", re: /^\S+ is waiting; it can only go back to "[^"]+"$/, code: "not_ready" },
  { name: "waiting exit actor", re: /^only the owner or the assignee can move \S+ out of waiting$/, code: "forbidden" },
  { name: "never ships", re: /^[\s\S]+ is a holding container and never ships$/, code: "not_ready" },
];

/**
 * The write half of a work PATCH, shared by the live proxy PATCH and the approval of a held conflict card (work-wolfpack-QH2OaKS), so both
 * give the same answer shape: `{ item, reassigned? }`. Inside the write queue. `holder` limits a feature cascade to the children that wolf holds.
 * `onRecordAppended` fires when a Record line was really added (the caller tells the console).
 */
export function applyPatchOps(
  roots: KbRoots,
  id: string,
  ops: WorkOp[],
  o: { holder?: string; knownWolf: (name: string) => void; onRecordAppended?: (id: string) => void },
): { item: Item; reassigned?: { id: string; from: string | null; to: string }[] } {
  const state = loadWorkState(roots);
  const item = state.get(id as never);
  if (!item) throw new HubError("not_found", `Work item not found: ${id}`);
  const finalOps: WorkOp[] = [];
  const reassigned: { id: string; from: string | null; to: string }[] = [];
  let current = item.assignee ? String(item.assignee) : null;
  for (const op of ops) {
    finalOps.push(op);
    if (op.op === "assign") {
      o.knownWolf(op.to);
      current = op.to;
    } else if (op.op === "moveTo" && roleOfWorkKind(item.kind) === "unit" && op.partOf) {
      // A move under a feature held by another wolf is a handoff: the task goes to that wolf in the same write.
      const target = state.get(op.partOf.trim() as never);
      if (target && roleOfWorkKind(target.kind) === "deliverable" && target.assignee && String(target.assignee) !== current) {
        const to = String(target.assignee);
        o.knownWolf(to);
        finalOps.push({ op: "assign", to });
        reassigned.push({ id, from: current, to });
        current = to;
      }
    }
  }
  const recordAdded = { count: 0 };
  const applied = applyOps(roots, id, finalOps, {}, { holder: o.holder, recordAdded });
  // A replay that deduped to nothing changed no file: no work.changed.
  return { item: applied, ...(reassigned.length ? { reassigned } : {}) };
}

/** Typed codes the work proxy puts in its `{error, code}` body for a failed WRITE (reads never get them). */
export const WORK_STORE_READ_ONLY = "work_store_read_only";
export const WORK_STORE_PERMISSION_DENIED = "work_store_permission_denied";
/** The target parent graduated or is archived (thrown by kb createWork/moveWork as ParentClosedError). */
const PARENT_CLOSED = "parent_closed";
/** A worker wrote the Record of an archived item (the work is no longer needed; its Record is closed). */
export const RECORD_CLOSED = "record_closed";

/**
 * THE errno table for write paths (applied by `mapWorkError(e, {write: true})` only; a failed read is never mapped here):
 *   EROFS            -> `work_store_read_only`: the store is deliberately read-only (my-hub ProtectSystem=strict). Retrying is pointless.
 *   EACCES / EPERM   -> `work_store_permission_denied`: looks like a permission fault, NOT a setting; the owner should check it.
 *   ENOSPC/EDQUOT/EIO and the rest -> generic `engine_error` (detail logged server-side).
 * Both typed errors are `engine_error` in the protocol enum (so the envelope status of /v1/work stays ERROR_HTTP_STATUS.engine_error)
 * with the typed code in `details.code`; `memory_unavailable` (409 everywhere else) is deliberately NOT reused.
 */
const PERMISSION = "this looks like a permission fault on the hub that the owner should check";
const ERRNO_TABLE: Record<string, { code: string; probe: string; post: string } | undefined> = {
  EROFS: {
    code: WORK_STORE_READ_ONLY,
    probe: "work store is read-only: this hub cannot write work items (writes are turned off; nothing was changed)",
    post: "work store became read-only during the write: the hub ledger may hold a partial change; the owner should run `hubd work-orphans` (hubd stopped) to check",
  },
  EACCES: {
    code: WORK_STORE_PERMISSION_DENIED,
    probe: `work store write was refused with a permission error (nothing was changed); ${PERMISSION}`,
    post: `work store write was refused with a permission error during the write: the hub ledger may hold a partial change; ${PERMISSION}, then run \`hubd work-orphans\` (hubd stopped)`,
  },
  EPERM: {
    code: WORK_STORE_PERMISSION_DENIED,
    probe: `work store write was refused with a permission error (nothing was changed); ${PERMISSION}`,
    post: `work store write was refused with a permission error during the write: the hub ledger may hold a partial change; ${PERMISSION}, then run \`hubd work-orphans\` (hubd stopped)`,
  },
};
/** An error thrown by the PRE-FLIGHT probe: nothing was appended, so its message may say "nothing was changed". */
class ProbeError extends Error {
  readonly probe = true;
  constructor(readonly underlying: unknown) {
    super(underlying instanceof Error ? underlying.message : String(underlying));
    const c = (underlying as NodeJS.ErrnoException | undefined)?.code;
    if (typeof c === "string") (this as unknown as NodeJS.ErrnoException).code = c;
  }
}

/**
 * PRE-FLIGHT WRITE PROBE. A work write appends its ledger event first and writes the item .md after (kb work-ops), so a store that
 * cannot be written would leave a ledger-only item. Before any op that appends and writes a .md, create and remove a temp file in
 * the target domains/<d>/work dir; if that fails nothing has been appended and the errno is mapped (above). The ledger is never
 * truncated or rewritten. A failure AFTER a passing probe (ENOSPC mid-op...) can still leave an orphan; `hubd work-orphans` covers it.
 * Tests: hubd-readonly.test.ts "probe: ...".
 */
export type WorkStoreProbe = (dir: string, stopAt: string) => void;
/** A valid domain name is one path segment: no separators, dots-only or traversal can ever reach the join. */
const DOMAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Module-level disk port (threading it would touch every exported signature here). */
const files = createSyncFilePort();
const validDomain = (d: string): boolean => DOMAIN_NAME.test(d) && !d.includes("..");
const isDir = (p: string): boolean => files.isDirectory(p);
const defaultProbe: WorkStoreProbe = (dir, stopAt) => {
  // The dir may not exist yet (first item of a domain): probe the nearest existing ancestor (mkdir -p needs it writable), but
  // never climb to the hub's own KB root or out of it.
  let d = dir;
  while (!isDir(d)) {
    const up = dirname(d);
    const rel = relative(stopAt, up);
    if (up === d || up === stopAt || rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      throw Object.assign(new Error(`work store directory ${relative(stopAt, dir) || dir} has no existing parent below the KB root`), { code: "ENOENT" });
    }
    d = up;
  }
  const f = join(d, `.probe-${randomBytes(8).toString("hex")}`);
  files.writeExclusive(f, "");
  files.unlink(f);
};
let probeImpl: WorkStoreProbe = defaultProbe;
/** TEST SEAM: replace the probe (e.g. to throw an EROFS error). Returns a restore function. */
export function setWorkStoreProbe(p: WorkStoreProbe): () => void {
  const prev = probeImpl;
  probeImpl = p;
  return () => void (probeImpl = prev);
}
/** Probe `domains/<domain>/work` for writability. A domain name must be one plain segment (letters, digits, `.`, `_`, `-`; no leading dot, no `..`): invalid_request for a request, engine_error when it comes from ledger state. */
export function probeWorkStore(roots: KbRoots, domain: string, source: "request" | "ledger" = "request"): void {
  // A bad name in a REQUEST is the caller's mistake (400); a bad name already in the ledger is the hub's own state problem (engine_error).
  if (!validDomain(domain))
    throw new HubError(source === "ledger" ? "engine_error" : "invalid_request", source === "ledger" ? "internal hub error" : "invalid domain name");
  try {
    probeImpl(workDir(roots, domain), roots.kbBase);
  } catch (e) {
    throw new ProbeError(e);
  }
}
/** Startup sweep: remove stale `.probe-*` files (a crash between create and unlink) from every domains/<d>/work dir. Best effort; returns the count. */
export function sweepProbeFiles(roots: KbRoots): number {
  let n = 0;
  const base = join(roots.kbBase, "domains");
  let domains: string[] = [];
  try {
    domains = files.list(base);
  } catch {
    return 0;
  }
  for (const d of domains) {
    const dir = join(base, d, "work");
    try {
      if (files.kind(join(base, d)) === "symlink" || files.kind(dir) === "symlink") continue;
      for (const f of files.list(dir)) {
        if (!/^\.probe-[0-9a-f]+$/.test(f)) continue;
        try {
          files.unlink(join(dir, f));
          n++;
        } catch {
          /* read-only store: leave it */
        }
      }
    } catch {
      /* no work dir */
    }
  }
  return n;
}
/** Probe the domain of each item (and, with `descendants`, of everything under it); an unknown id is left to the op's own not-found. */
function probeItemDomains(roots: KbRoots, ids: string[], descendants = false): void {
  const items = loadWorkState(roots);
  const childrenOf = new Map<string, string[]>(); // built ONCE: no nested scans
  if (descendants)
    for (const c of items.values()) if (c.partOf) childrenOf.set(c.partOf as string, [...(childrenOf.get(c.partOf as string) ?? []), c.id as string]);
  const domains = new Set<string>();
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const it = items.get(id as WorkId);
    if (!it) return;
    domains.add(it.domain as string);
    for (const c of childrenOf.get(id) ?? []) walk(c);
  };
  ids.forEach(walk);
  for (const d of domains) probeWorkStore(roots, d, "ledger");
}

/**
 * Map a work-ops failure to a protocol error via GUARD_MESSAGES. Everything else is `engine_error` (generic message, detail logged).
 * With `write: true` an EROFS / EACCES / EPERM errno is mapped through ERRNO_TABLE first; reads (`write` unset) never are.
 */
export function mapWorkError(e: unknown, opts: { write?: boolean } = {}): HubError {
  if (e instanceof HubError) return e;
  if (e instanceof Error && (e as { code?: unknown }).code === PARENT_CLOSED) return new HubError("conflict", e.message, { code: PARENT_CLOSED });
  const errno = e instanceof Error ? (e as NodeJS.ErrnoException).code : undefined;
  const typed = opts.write && typeof errno === "string" ? ERRNO_TABLE[errno] : undefined;
  if (typed) {
    const atProbe = (e as { probe?: boolean }).probe === true;
    console.error(`hubd: work store write failed${atProbe ? " (pre-flight probe)" : " AFTER the ledger append"}:`, e);
    return new HubError("engine_error", atProbe ? typed.probe : typed.post, { code: typed.code });
  }
  const m = e instanceof Error && typeof (e as NodeJS.ErrnoException).code !== "string" ? e.message : undefined;
  const hit = m === undefined ? undefined : GUARD_MESSAGES.find((g) => g.re.test(m));
  if (hit) return new HubError(hit.code, m!);
  console.error("hubd: unmapped work write failure:", e);
  return new HubError("engine_error", "internal hub error");
}

/** Serialises async/sync critical sections in this process, in arrival order; a failed section does not poison the queue. */
export class WriteQueue {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => T | Promise<T>): Promise<T> {
    const p = this.tail.then(fn, fn);
    this.tail = p.catch(() => undefined);
    return p;
  }
}

/** Ledger bytes appended since `offset`, parsed. Lines that are not JSON objects are skipped. */
export function readLedgerSince(roots: KbRoots, offset: number): { events: LedgerEvent[]; end: number } {
  const file = workLedgerFile(roots);
  let size = 0;
  try {
    size = files.statStrict(file).size;
  } catch (e) {
    // A missing ledger is empty; any other failure is surfaced (the caller must not mistake it for "nothing appended").
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { events: [], end: 0 };
    throw e;
  }
  if (size <= offset) return { events: [], end: size };
  const buf = files.readBytesFrom(file, offset, size - offset);
  const events: LedgerEvent[] = [];
  for (const line of buf.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === "object" && !Array.isArray(o)) events.push(o as LedgerEvent);
    } catch {
      /* ignore */
    }
  }
  return { events, end: size };
}

/** Current ledger size; a missing ledger is 0. Any other stat failure (EACCES, EIO, ...) throws, so the hook skips its diff. */
export function ledgerSize(roots: KbRoots): number {
  try {
    return files.statStrict(workLedgerFile(roots)).size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
}

export interface WorkWriterOptions {
  roots: KbRoots;
  /** Releases the cross-process writer lock; called once, after the last queued write. */
  release: () => void;
  /** TEST SEAM: awaited inside the queue before each write runs (lets a test hold a write in flight). */
  gate?: () => Promise<void> | void;
  /** Attribution merged into every ledger event this actor's write appends, AT APPEND TIME (kb withLedgerAttribution). Undefined = none. */
  stamp?: (actor: Actor) => LedgerAttribution | undefined;
}

export type WorkAppendedListener = (batch: { actor: Actor; events: LedgerEvent[] }) => void;

/**
 * The one entry for work mutations: serialises them in the in-process queue and fires the post-append hook.
 *
 * Close protocol: `close()` sets `closing` (new writes get a retryable `busy` error), queued writes drain, THEN the lock is
 * released. No write can run after release: admission is checked synchronously at enqueue time and the release is itself queued.
 */
export function createWorkWriter(opts: WorkWriterOptions) {
  const { roots } = opts;
  const queue = new WriteQueue();
  const listeners = new Set<WorkAppendedListener>();
  const failedListeners = new Set<() => void>();
  // The diff could not be taken (probe or read failed): events may have been appended unseen. Tell subscribers.
  const appendFailed = () => {
    for (const l of failedListeners) {
      try {
        l();
      } catch (e) {
        console.error("hubd: append-failed listener failed:", e);
      }
    }
  };
  let closing = false;
  let released = false;

  const write = <T>(actor: Actor, fn: () => T): Promise<T> => {
    if (closing) return Promise.reject(new HubError("busy", "hub is shutting down; retry against the restarted hub"));
    return queue.run(async () => {
      if (released) throw new HubError("busy", "hub is shut down");
      await opts.gate?.();
      let before: number | undefined;
      try {
        before = ledgerSize(roots);
      } catch (e) {
        console.error("hubd: ledger size probe failed:", e);
      }
      const probeFailed = before === undefined;
      let result: T | undefined;
      let failure: HubError | undefined;
      try {
        result = withLedgerAttribution(opts.stamp?.(actor), fn);
      } catch (e) {
        failure = mapWorkError(e, { write: true });
      }
      // The hook diff must never mask the write's own result or error. It also runs when the op threw after appending.
      // INVARIANT: hubd is the SOLE writer of the ledger (writer lock + this queue), so every byte appended between `before` and
      // now belongs to this write; with any other writer the diff would misattribute their events to this actor.
      if (before !== undefined) {
        try {
          const { events } = readLedgerSince(roots, before);
          if (events.length > 0) {
            for (const l of listeners) {
              try {
                l({ actor, events });
              } catch (e) {
                console.error("hubd: work listener failed:", e);
              }
            }
          }
        } catch (e) {
          console.error("hubd: post-append hook failed:", e);
          appendFailed();
        }
      } else if (probeFailed) appendFailed();
      if (failure) throw failure;
      return result as T;
    });
  };

  return {
    write,
    onAppended(l: WorkAppendedListener): () => void {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    /** Fired when a write's ledger diff could not be taken, so appended events may have gone unannounced. Returns an unsubscribe. */
    onAppendFailed(l: () => void): () => void {
      failedListeners.add(l);
      return () => void failedListeners.delete(l);
    },
    /** Stop admitting writes, drain the queue, release the lock. Idempotent. */
    close(): Promise<void> {
      closing = true;
      return queue.run(() => {
        if (released) return;
        released = true;
        opts.release();
      });
    },
    get closing(): boolean {
      return closing;
    },
  };
}
