/**
 * graduate.ts — graduating finished work into the KB
 *
 * Graduation is manual (the console's Graduate button or the task_graduate tool) and
 * goes through the SAME route as every other piece of knowledge: the item's
 * plan, Record, Outcomes and tasks are turned into contributions by the normal
 * distill step (with a short graduation framing in its prompt), shown to the
 * owner as a preview, and only then written to the wolf's inbox. The librarian's sweep
 * routes each one by alias or subject check, like any contribution. There are
 * no owned or special entries.
 *
 *   build input   plan (document minus Record/Outcomes) + Record + Outcomes +
 *                 task titles + the parent initiative's title and goal
 *   preview       distill locally; contributions, History lines, warnings
 *   confirm       ship if needed → emit contributions → mark graduated → archive
 *
 * A feature of a STANDING initiative is the exception: it keeps its own entry,
 * a fixed record of its period written verbatim from the item's own document
 * (see renderFeatureEntry), grouped under the initiative's entry. The model
 * contributes the entry's summary and any lasting decisions/findings only.
 *
 * Before the preview (and again at confirm) the pending observations tagged to
 * the feature or its tasks are folded into its Record (see DrainWork). This
 * reaches only the graduating wolf's own pool (the durable pool, or on pi the
 * current session's ledger). Other wolves' pools and unconsolidated ledgers of
 * earlier pi sessions are NOT drained: their tagged observations are discarded
 * and logged at their next consolidation, once the item is archived.
 *
 * Den topic ids: `work-<domain>-<id>` (the item), `…~<slug>` (splits) and the
 * initiative's own `work-<domain>-<initiativeId>` (a stable alias key).
 */
import { createHash } from "node:crypto";
import type { Engine } from "@wolfpack/engine";
import { isComplete, isReadyToGraduate, isGraduatable, roleOfWorkKind, type WorkItem, type WorkQuery } from "@wolfpack/kb-core";
import { resolveRetiredIds, type KbRoots } from "@wolfpack/kb-core";
import { deliveredBullets, mergeDelivered, parseKbNotes, type DeliveredBullet } from "@wolfpack/work";
import { distillTopic, existingFor, type DistilledContribution, type DistillInput, type DistillResult } from "../den/distill.js";
import type { KbPort } from "../kb-port/kb-port.js";
import { extractRecord, recordLines as recordLinesOf, withoutRecord } from "../work-log/work-record.js";
import { numberRecordLines, stripSources } from "@wolfpack/work/node";
import { readRecordArchive, withArchivedRecord } from "./graduate-archive.js";
import { staleBuildWarning } from "./build-stamp.js";
import { hasRollupZone, outcomesText, stripRollupMarkers, totalsText, totalsValues, withoutRollup } from "./rollup.js";
import { scanSecrets } from "@wolfpack/kb-core";
import { capSummary } from "@wolfpack/protocol";

/** Roles, not kind names: a workspace that renames its kinds graduates the same way. */
const isContainerRole = (i: { kind: string }): boolean => roleOfWorkKind(i.kind) === "container";
const isDeliverable = (i: { kind: string }): boolean => roleOfWorkKind(i.kind) === "deliverable";

// ════════════════════════════════════════════════════════════════════════════
// 1 · ELIGIBILITY
// ════════════════════════════════════════════════════════════════════════════

/**
 * Ready to graduate (shown in /task, triggered with `g` — never automatic):
 *   feature     all its tasks are complete (at least one), not graduated yet.
 *               The Work API moves such a feature to `shipped`; an `in_build`
 *               one with all tasks done (not yet migrated) is accepted too.
 *   initiative  all its current features have graduated (more can be added
 *               later, so it never completes on its own), not graduated yet,
 *               and not standing (a standing initiative never completes)
 *   task/issue/spike  shipped or live, not graduated yet, and loose: in the
 *               Inbox or without a parent. Tasks inside a real feature
 *               never graduate alone; they go with their feature.
 * Holding containers (the Inbox) never graduate.
 */
export function readyToGraduate(item: WorkItem | undefined, all: WorkItem[]): item is WorkItem {
  return isReadyToGraduate(item, all); // roles and phases from the workspace shape (@wolfpack/work rules)
}

/** Whether `item` can graduate now and, when it cannot, why in a few words ("2 tasks open"). Mirrors readyToGraduate. */
export function readinessOf(item: WorkItem | undefined, all: WorkItem[]): { ready: boolean; reason?: string } {
  if (!item) return { ready: false, reason: "not found" };
  const ready: boolean = readyToGraduate(item, all);
  if (ready) return { ready: true };
  return whyNot(item, all);
}

function whyNot(item: WorkItem, all: WorkItem[]): { ready: false; reason: string } {
  if (item.graduated) return { ready: false, reason: "already graduated" };
  if (item.archived) return { ready: false, reason: "archived" };
  const kids = all.filter((i) => i.partOf === item.id);
  const role = roleOfWorkKind(item.kind);
  if (role === "deliverable") {
    if (kids.length === 0) return { ready: false, reason: "no tasks yet" };
    const open = kids.filter((k) => !isComplete(k)).length;
    return { ready: false, reason: `${open} task${open === 1 ? "" : "s"} open` };
  }
  if (role === "container") {
    if (item.standing) return { ready: false, reason: "a standing initiative never graduates" };
    const deliverables = kids.filter((k) => roleOfWorkKind(k.kind) === "deliverable");
    if (deliverables.length === 0) {
      const open = kids.filter((k) => !isComplete(k)).length;
      return { ready: false, reason: kids.length === 0 ? "no features yet" : `${open} task${open === 1 ? "" : "s"} open` };
    }
    const open = deliverables.filter((k) => !k.graduated).length;
    return { ready: false, reason: `${open} feature${open === 1 ? "" : "s"} not graduated` };
  }
  return { ready: false, reason: role === "unit" ? (isComplete(item) ? "belongs to a feature" : "not shipped yet") : `a ${item.kind} does not graduate` };
}

/** Check if a work item is eligible for graduation */
export function canGraduate(item: WorkItem): boolean {
  return isGraduatable(item);
}

/**
 * What graduating `item` archives: the item and everything under it that is
 * not archived yet (a feature's tasks; an initiative's remaining children).
 * Archived work leaves /task; its ledger history stays.
 */
export function archiveSet(item: WorkItem, all: WorkItem[]): WorkItem[] {
  const out: WorkItem[] = [];
  const walk = (i: WorkItem) => {
    if (!i.archived) out.push(i);
    for (const child of all.filter((c) => c.partOf === i.id)) walk(child);
  };
  walk(item);
  return out;
}

/** The initiative a feature belongs to (standing ones included), if any. */
export function initiativeOf(feature: WorkItem, all: WorkItem[]): WorkItem | undefined {
  const parent = feature.partOf ? all.find((p) => p.id === feature.partOf) : undefined;
  return parent && isContainerRole(parent) ? parent : undefined;
}

/** A feature whose initiative is standing: it graduates into its own pinned entry. */
export function isStanding(item: WorkItem, all: WorkItem[]): boolean {
  return isDeliverable(item) && !!initiativeOf(item, all)?.standing;
}

// ════════════════════════════════════════════════════════════════════════════
// 2 · THE GRADUATION INPUT
// ════════════════════════════════════════════════════════════════════════════

const WORK_ID = /\bwork-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9A-Za-z]{7}\b/g;
const SECTION_CAP = 8_000;
const MAX_INPUT_CHARS = 28_000;

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).trimEnd()}\n…(truncated)` : t);

export interface GraduationInput {
  /** What distill reads. */
  text: string;
  /** The graduating item, whose id History lines cite. */
  workId: string;
  /** Totals values that must survive distill. */
  totals: Array<{ key: string; value: string }>;
  /** The initiative whose entry this graduation also updates, if any. */
  initiative?: WorkItem;
}

/**
 * The raw material for distill: the item's plan (its document minus Record and
 * Outcomes), its Record, its Outcomes (and Totals), its tasks, and the parent
 * initiative's title and goal. Work ids other than the item's own are removed.
 */
export function buildGraduationInput(opts: {
  item: WorkItem;
  all: WorkItem[];
  /** The item's working document. */
  body: string;
  /** The KB mirror: link-back notes naming retired entries are followed to their survivors. */
  roots?: KbRoots;
}): GraduationInput {
  const { item, all } = opts;
  const body = opts.body ?? "";
  const isInitiative = isContainerRole(item);
  const initiative = isInitiative ? item : initiativeOf(item, all);
  const tasks = all.filter((t) => t.partOf === item.id && !isDeliverable(t));
  const features = isInitiative ? all.filter((f) => f.partOf === item.id && isDeliverable(f)) : [];

  const record = extractRecord(body);
  const plan = withoutRollup(withoutRecord(body))
    .replace(/^#\s+.*\n+/, "")
    .trim();
  const outcomes = outcomesText(body);
  const totals = totalsValues(body);

  // Entries the initiative's earlier graduations already updated (from the link-back notes).
  const siblings = initiative ? all.filter((f) => f.partOf === initiative.id && isDeliverable(f) && f.graduated && f.id !== item.id) : [];
  const known = [...new Set(siblings.flatMap((f) => linksOf(f, opts.roots)))];

  const lines: string[] = [`GRADUATION OF ${item.kind}: ${item.title}`, `WORK ID: ${item.id}`];
  if (item.successCriteria) lines.push(`DONE WHEN: ${item.successCriteria}`);
  if (initiative && isStanding(item, all))
    lines.push("", "STANDING FEATURE: this feature is kept as its own entry (written from the document, not by you); give it a summary.");
  if (initiative) {
    lines.push(
      "",
      `INITIATIVE${isInitiative ? " (THIS ITEM: write ONLY the initiative contribution)" : ""}${initiative.standing ? " (standing: never completes)" : isInitiative ? " (COMPLETE)" : ""}: ${initiative.title}`,
      ...(initiative.successCriteria ? [`INITIATIVE GOAL: ${initiative.successCriteria}`] : []),
      ...(known.length ? [`KNOWN ENTRIES (subjects earlier features of this initiative updated): ${known.map((k) => `[[${k}]]`).join(", ")}`] : []),
    );
  }
  if (features.length) {
    lines.push("", "FEATURES DELIVERED:");
    for (const f of features) {
      const kb = linksOf(f, opts.roots);
      lines.push(`- ${f.title}${f.successCriteria ? ` — ${f.successCriteria}` : ""}${kb.length ? ` (entries: ${kb.map((k) => `[[${k}]]`).join(", ")})` : ""}`);
    }
  }
  if (plan) lines.push("", "PLAN (written before the work; may be outdated, the Record and Outcomes win):", clip(plan, SECTION_CAP));
  if (record) lines.push("", clip(numberRecordLines(record).replace(/^## Record/, "RECORD:"), SECTION_CAP));
  if (outcomes) lines.push("", "OUTCOMES:", clip(outcomes, SECTION_CAP));
  if (totals.length) {
    lines.push("", "TOTALS (each value must appear unchanged in what you write):", ...totals.map((t) => `- ${t.key}: ${t.value}`));
  } else if (totalsText(body)) {
    lines.push("", "TOTALS:", totalsText(body));
  }
  if (tasks.length) {
    lines.push("", "TASKS:");
    for (const t of tasks) lines.push(`- ${t.title} (${t.stage})${t.successCriteria ? `: ${t.successCriteria}` : ""}`);
  }

  const text = lines
    .join("\n")
    .replace(WORK_ID, (m) => (m === item.id ? m : ""))
    .replace(/\(\s*\)/g, "");
  return {
    text: clip(text, MAX_INPUT_CHARS),
    workId: item.id as string,
    totals,
    ...(initiative ? { initiative } : {}),
  };
}

/** The most a standing feature's entry body holds. */
export const FEATURE_ENTRY_CAP = 60_000;

/**
 * The body of a standing feature's own entry: the item's document as authored
 * (Plan, Outcomes, Totals and Record included) without the rollup marker
 * comments and the leading title line, plus a `## Tasks` list (title, stage)
 * when the document has no rollup zone to carry them. Work ids, commit hashes
 * and deploy status are kept: the entry is a fixed record of its period.
 * Longer than FEATURE_ENTRY_CAP: cut there and `truncated` is set.
 */
export function renderFeatureEntry(item: WorkItem, tasks: WorkItem[], body: string): { text: string; truncated: boolean } {
  const doc = stripRollupMarkers(body ?? "")
    .replace(/^\s*#\s+[^\n]*\n+/, "")
    .trim();
  const parts = [doc];
  if (!hasRollupZone(body ?? "") && tasks.length) {
    parts.push(["## Tasks", "", ...tasks.map((t) => `- ${t.title} (${t.stage})`)].join("\n"));
  }
  const text = parts.filter(Boolean).join("\n\n").trim() || item.title;
  if (text.length <= FEATURE_ENTRY_CAP) return { text, truncated: false };
  return { text: `${text.slice(0, FEATURE_ENTRY_CAP).trimEnd()}\n\n…(truncated)`, truncated: true };
}

// ════════════════════════════════════════════════════════════════════════════
// 3 · PREVIEW
// ════════════════════════════════════════════════════════════════════════════

/**
 * The wire value that archives. Archived is an item flag since F6-11; the hub maps `PATCH { stage: "archived" }` to it
 * (the /v1/work routes are F7's), so graduation still asks for it through the client's stage call.
 */
const ARCHIVE_WIRE_STAGE = "archived";

/** The Work API as graduation needs it (the extensions' WorkClient fits). */
export interface GraduationClient {
  query(q?: WorkQuery): Promise<WorkItem[]>;
  getWithBody(id: string): Promise<{ item: WorkItem; body: string | null }>;
  stage(id: string, to: string): Promise<WorkItem>;
  note(id: string, text: string): Promise<WorkItem | undefined>;
}

/** The client of an owner's direct graduation (`confirmGraduation`): wolves file a request instead, so their `WorkClient` has no `graduate`. */
export interface DirectGraduationClient extends GraduationClient {
  graduate(id: string): Promise<WorkItem>;
}

/**
 * The items graduation reasons over, fetched with a few small calls instead of listing the whole domain (which is
 * nearly the whole work store): the item, its descendants (`partOf` queries, only for kinds that can have children),
 * its parent, and for a feature its parent's other children (the initiative's sibling features). When the item
 * cannot be fetched the domain-less full listing is the fallback, so a missing id still reports "not ready".
 */
export async function loadGraduationScope(client: GraduationClient, id: string): Promise<WorkItem[]> {
  let item: WorkItem;
  try {
    item = (await client.getWithBody(id)).item;
    if (!item) throw new Error("not found");
  } catch {
    return (await client.query({})) ?? [];
  }
  const byId = new Map<string, WorkItem>([[item.id as string, item]]);
  const add = (items: WorkItem[] | undefined) => {
    for (const i of items ?? []) if (!byId.has(i.id as string)) byId.set(i.id as string, i);
  };
  const childrenOf = async (parent: string) => (await client.query({ partOf: parent })) ?? [];

  // Descendants: only features, initiatives and containers hold children.
  const holds = (i: WorkItem) => isDeliverable(i) || isContainerRole(i);
  const queue: WorkItem[] = holds(item) ? [item] : [];
  const walked = new Set<string>();
  while (queue.length) {
    const cur = queue.shift()!;
    if (walked.has(cur.id as string)) continue;
    walked.add(cur.id as string);
    const kids = (await childrenOf(cur.id as string)).filter((k) => k.partOf === cur.id);
    add(kids);
    queue.push(...kids.filter(holds));
  }

  if (item.partOf) {
    try {
      const parent = (await client.getWithBody(item.partOf as string)).item;
      if (parent) {
        byId.set(parent.id as string, parent);
        if (isDeliverable(item)) add((await childrenOf(parent.id as string)).filter((k) => k.partOf === parent.id));
      }
    } catch {
      /* a vanished parent reads as no parent */
    }
  }
  return [...byId.values()];
}

export interface PreviewContribution {
  /** Den topic id it is emitted under. */
  id: string;
  title: string;
  summary: string;
  body: string;
  initiative: boolean;
  /** The `- ` lines of its History section (they carry the work id). */
  history: string[];
  /** The existing entry distill says this is about (a hint for the librarian's subject check). */
  target?: string;
  /** A standing feature's own entry: stored verbatim, pinned to the item, grouped under the initiative. */
  feature?: boolean;
  /** Provenance copied to the entry's properties: the item, its tasks, the Record lines (see sourceOf). */
  source?: { feature?: string; tasks?: string[]; recordLines?: string[]; recordLinesScope?: "record" };
}

/**
 * Where the graduated knowledge came from: the item holding the Record, its tasks, and the refs of the Record's
 * lines (the lines carry the observation ids; the observation archive holds the observations). Every entry of a
 * graduation gets the whole Record's lines: the model does not say which line fed which entry. Initiatives have no Record.
 */
function sourceOf(item: WorkItem, all: WorkItem[], rawBody: string, picked?: string[]): PreviewContribution["source"] {
  if (isContainerRole(item)) return undefined;
  const tasks = all.filter((t) => t.partOf === item.id && !isDeliverable(t)).map((t) => t.id as string);
  const lines = recordLinesOf(rawBody);
  // The model's [rN] are 1-based positions in the Record as numbered for it; only real ones count.
  const own = [...new Set((picked ?? []).map((p) => Number(/\d+/.exec(p)?.[0]) - 1).filter((i) => i >= 0 && i < lines.length))].map((i) => lines[i].ref);
  const recordLines = own.length ? own : lines.map((l) => l.ref);
  return {
    feature: item.id as string,
    ...(tasks.length ? { tasks } : {}),
    ...(recordLines.length ? { recordLines } : {}),
    // the model did not map the entry to lines (or it is the feature's own document): the refs are the whole Record
    ...(!own.length && recordLines.length ? { recordLinesScope: "record" as const } : {}),
  };
}

/**
 * Folds the pending pool observations tagged with any of these work ids (the item, its tasks, and for an initiative
 * its features' tasks) into their Records, through the same consolidation that writes Records normally. Resolves with
 * how many it folded; REJECTS when any stayed pending (LLM or Work API error), so graduation stops before anything
 * is archived. Each path supplies its own: the durable pool (harness drainWorkObservations) or pi's ledger
 * (orchestrator.drainWork). It can only reach the pool of the wolf that runs the graduation.
 */
export type DrainWork = (
  workIds: string[],
) => Promise<{ folded: number; /** Observations of an archived/deleted item, logged and dropped (not counted in folded). */ discarded?: number }>;

/** The longest a graduation waits for the drain (the model and the Work API are involved). */
const DRAIN_TIMEOUT_MS = 3 * 60 * 1000;

/** The ids a graduation drains: the item and everything under it (its tasks; an initiative's features and their tasks). */
export function drainScope(item: WorkItem, all: WorkItem[]): string[] {
  const out: string[] = [];
  const walk = (i: WorkItem) => {
    out.push(i.id as string);
    for (const child of all.filter((c) => c.partOf === i.id)) walk(child);
  };
  walk(item);
  return out;
}

async function finalPassFor(pass: ((id: string) => Promise<unknown>) | undefined, item: WorkItem): Promise<void> {
  if (!pass) return;
  try {
    await pass(item.id as string);
  } catch {
    /* the tidy is optional */
  }
}

async function drainFor(
  drain: DrainWork | undefined,
  item: WorkItem,
  all: WorkItem[],
  onProgress?: (m: string) => void,
  timeoutMs = DRAIN_TIMEOUT_MS,
): Promise<number> {
  if (!drain) return 0;
  onProgress?.("folding pending observations into the Record…");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
    });
    return (await Promise.race([drain(drainScope(item, all)), timeout])).folded;
  } catch (err) {
    throw new Error(
      `graduation stopped, nothing archived: pending observations could not be folded into the Record (${err instanceof Error ? err.message : String(err)}). Try again.`,
    );
  } finally {
    clearTimeout(timer);
  }
}

export interface GraduationPreview {
  itemId: string;
  kind: string;
  title: string;
  domain: string;
  contributions: PreviewContribution[];
  /** 1-2 line summary of what graduating the item puts in the KB: the item's own entry summary. Absent on older previews. */
  summary?: string;
  /** Pending observations folded into the Record just before distill. */
  foldedObservations?: number;
  /** Non-blocking: Totals values not carried over, a missing History line… */
  warnings: string[];
  /** Set when distill's output still breaks the knowledge lint: it cannot be sent. */
  blocked?: string;
  /** Items archived by a confirmed graduation (the item first, then what it contains). */
  archive: Array<{ id: string; title: string }>;
  /** Identifies exactly this preview (the durable confirmation token). */
  token: string;
  createdAt: string;
}

/**
 * The initiative entry's `## Delivered` bullets: each graduated feature of the
 * initiative (and the one graduating now) with the entries its link-back notes
 * name. A feature with no notes yet is listed without links.
 */
export function deliveredFor(initiative: WorkItem, item: WorkItem, all: WorkItem[], roots?: KbRoots): DeliveredBullet[] {
  const features = all.filter((f) => f.partOf === initiative.id && isDeliverable(f) && (f.graduated || f.id === item.id));
  // A standing initiative lists its features in the order they happened.
  if (initiative.standing) features.sort((a, b) => String(a.created).localeCompare(String(b.created)));
  return features.map((f) => ({ title: f.title, links: linksOf(f, roots) }));
}

/**
 * The entries a work item's link-back notes name, each followed through the
 * retire chain to the live entry that replaced it (retired ids with no
 * survivor are dropped, duplicates collapsed). Without the KB mirror the notes
 * are taken as they are. See resolveRetiredIds for what the wolf can know.
 */
export function linksOf(f: WorkItem, roots?: KbRoots): string[] {
  const all = parseKbNotes((f as { log?: { at: string; text: string }[] }).log ?? []).all; // items from the fold carry no log (F7-4); the Record supplies links once F7-9 moves graduation to the hub
  return roots ? resolveRetiredIds(roots, all, { workId: f.id as string }) : all;
}

const historyOf = (body: string): string[] => {
  const at = body.search(/^## History[ \t]*$/m);
  if (at < 0) return [];
  return body
    .slice(at)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "));
};

/**
 * Build the graduation input, distill it locally and return what would be
 * sent. Nothing is written anywhere. Throws when the item is not ready.
 */
export async function previewGraduation(opts: {
  client: GraduationClient;
  engine: Engine;
  /** The KB door: lint for the distill check, nearest for the entries it is shown. */
  kb: KbPort;
  id: string;
  /** Today (YYYY-MM-DD); tests pin it. */
  today?: string;
  /** The KB mirror: when given, distill is shown the nearest existing entries. */
  roots?: KbRoots;
  /** Folds the pending observations first (every graduation entry point passes one). */
  drain?: DrainWork;
  /** Drain time limit (default DRAIN_TIMEOUT_MS); tests shorten it. */
  drainTimeoutMs?: number;
  /** Final feature pass (features only, once: the pass carries its own marker). Runs after the drain, before the distill. Never blocks. */
  finalPass?: (featureId: string) => Promise<unknown>;
  onProgress?: (msg: string) => void;
  /** The items already loaded with loadGraduationScope for this id (saves a second fetch). */
  scope?: WorkItem[];
}): Promise<GraduationPreview> {
  const { client, id } = opts;
  const all = opts.scope ?? (await loadGraduationScope(client, id));
  const item = all.find((i) => i.id === id);
  if (!item || !readyToGraduate(item, all)) throw new Error(`${(item as WorkItem | undefined)?.title ?? id} is not ready to graduate`);

  const folded = await drainFor(opts.drain, item, all, opts.onProgress, opts.drainTimeoutMs);
  await finalPassFor(opts.finalPass, item);
  return distillPreview(opts, item, all, folded);
}

async function distillPreview(
  opts: {
    client: GraduationClient;
    engine: Engine;
    kb: KbPort;
    id: string;
    today?: string;
    roots?: KbRoots;
    onProgress?: (msg: string) => void;
  },
  item: WorkItem,
  all: WorkItem[],
  folded: number,
): Promise<GraduationPreview> {
  // Legacy wolf-side path (the extension's preview, until F7-11/F18 delete it): the model call is the hub's now (hubd graduation-job.ts); this glue only runs the same two halves.
  const { client, engine, id } = opts;
  const { body: rawBody } = await client.getWithBody(id);
  const req = graduationDistillInput({ item, all, rawBody, roots: opts.roots, today: opts.today });
  opts.onProgress?.(`distilling ${req.graduation.text.length} chars…`);
  const r = await distillTopic(
    engine,
    {
      ...req.distill,
      ...(opts.roots ? { existing: await existingFor(opts.kb, item.domain as string, graduationExistingQuery(item, req.graduation.text)) } : {}),
    },
    opts.kb,
  );
  return assembleGraduationPreview({ item, all, rawBody, req, r, roots: opts.roots, folded });
}

/** What the distill step is shown for one graduation (pure: no model call, no KB search), and the graduation input it was built from. */
export interface GraduationDistillRequest {
  distill: DistillInput;
  graduation: GraduationInput;
}

export function graduationDistillInput(o: {
  item: WorkItem;
  all: WorkItem[];
  rawBody: string | null;
  roots?: KbRoots;
  today?: string;
}): GraduationDistillRequest {
  const { item, all } = o;
  // The sources in the Record's comments are for audit: the model and the entries never see them.
  const body = o.rawBody === null ? null : stripSources(withArchivedRecord(o.rawBody, readRecordArchive(o.roots, item.id as string)));
  const input = buildGraduationInput({ item, all, body: body ?? "", roots: o.roots });
  const isInitiative = isContainerRole(item);
  const standing = isStanding(item, all);
  return {
    graduation: input,
    distill: {
      id: item.id as string,
      title: item.title,
      summary: item.successCriteria || item.title,
      body: input.text,
      domain: item.domain as string,
      date: o.today ?? new Date().toISOString().slice(0, 10),
      graduation: {
        workId: input.workId,
        ...(input.initiative ? { initiativeTopicId: input.initiative.id as string, initiativeTitle: input.initiative.title } : {}),
        totals: input.totals,
        ...(isInitiative ? { only: "initiative" as const } : {}),
        ...(standing ? { standingFeature: { title: item.title } } : {}),
      },
    },
  };
}

/** The query the nearest existing entries are looked up with. */
export function graduationExistingQuery(item: WorkItem, inputText: string): { title: string; summary: string } {
  return { title: item.title, summary: `${item.successCriteria || ""}\n${inputText.slice(0, 1500)}` };
}

/** The preview from the distill output (pure: no model call). */
export function assembleGraduationPreview(o: {
  item: WorkItem;
  all: WorkItem[];
  rawBody: string | null;
  req: GraduationDistillRequest;
  r: DistillResult;
  roots?: KbRoots;
  folded: number;
}): GraduationPreview {
  const { item, all, r, req, folded } = o;
  const id = item.id as string;
  const rawBody = o.rawBody;
  const body = rawBody === null ? null : stripSources(rawBody);
  const source = sourceOf(item, all, rawBody ?? "");
  const input = req.graduation;
  const standing = isStanding(item, all);
  const opts = { roots: o.roots };

  const delivered = input.initiative ? deliveredFor(input.initiative, item, all, opts.roots) : [];
  const featureWarnings: string[] = [];
  // The standing feature's entry: the item's own document, not the model's text.
  const featureContribution = (summary: string): PreviewContribution => {
    const tasks = all.filter((t) => t.partOf === item.id && !isDeliverable(t));
    const rendered = renderFeatureEntry(item, tasks, body ?? "");
    if (rendered.truncated) featureWarnings.push(`the feature entry was cut at ${FEATURE_ENTRY_CAP} characters`);
    // Credentials never reach the shared KB: redacted here, so what is previewed is what is sent.
    const scan = scanSecrets(rendered.text);
    for (const f of scan.findings) featureWarnings.push(`redacted ${f.count} ${f.kind}${f.count === 1 ? "" : "s"} from the feature entry; check the document`);
    // The title and summary are stored too (the summary may be model-written).
    const sum = scanSecrets(summary);
    const ttl = scanSecrets(item.title);
    for (const f of [...sum.findings, ...ttl.findings])
      featureWarnings.push(`redacted ${f.count} ${f.kind}${f.count === 1 ? "" : "s"} from the feature entry's title or summary; check the document`);
    return {
      id: item.id as string,
      title: ttl.text,
      summary: sum.text,
      body: `# ${ttl.text}\n\n${scan.text}\n`,
      initiative: false,
      history: [],
      feature: true,
      ...(source ? { source } : {}),
    };
  };
  let contributions: PreviewContribution[] = r.outputs.map((o: DistilledContribution) => {
    if (o.feature) return featureContribution(o.summary);
    // The initiative's list of delivered features is built here, not by the model.
    const text = o.initiative ? mergeDelivered(o.body, delivered) : o.body;
    return {
      id: o.id,
      title: o.title,
      summary: o.summary,
      body: text,
      initiative: !!o.initiative,
      history: historyOf(text),
      ...(o.target ? { target: o.target } : {}),
      ...(!o.initiative && !isContainerRole(item) ? { source: sourceOf(item, all, rawBody ?? "", o.recordLines) } : {}),
    };
  });
  if (standing && !contributions.some((c) => c.feature)) contributions.push(featureContribution(item.successCriteria || item.title));
  if (standing) {
    // Emit order: the initiative, the feature, then the subjects.
    const rank = (c: PreviewContribution) => (c.initiative ? 0 : c.feature ? 1 : 2);
    contributions = [...contributions].sort((a, b) => rank(a) - rank(b));
  }
  const stale = staleBuildWarning();
  const warnings = [
    ...featureWarnings,
    ...(stale ? [`Stale build: ${stale}`] : []),
    ...r.missingTotals.map((m) => `Totals: ${m} is not in the distilled text`),
    ...r.warnings,
    ...r.after.filter((f) => !["commit-hash", "work-id", "test-count", "deploy-status", "dated-heading"].includes(f.code)).map((f) => `lint: ${f.message}`),
  ];
  // Name the offending line of each held code, so the owner can see what the writer wrote.
  const heldLines = r.heldDetail
    .split("\n")
    .filter(Boolean)
    .map((l) => (l.length > 120 ? `${l.slice(0, 119)}…` : l));
  const blocked = r.heldCodes.length
    ? `the distilled text still breaks the knowledge lint (${r.heldCodes.join(", ")}); run g again${heldLines.length ? `\n${heldLines.join("\n")}` : ""}`
    : undefined;
  const archive = archiveSet(item, all).map((a) => ({ id: a.id as string, title: a.title }));
  // The owner-facing summary: the distill's own, else the item's entry summary (the first contribution's when none is the item's), cut at a word boundary.
  const own = contributions.find((c) => c.id === (id as string)) ?? contributions[0];
  const itemSummary = capSummary(scanSecrets(r.summary ?? own?.summary ?? "").text);
  const token = createHash("sha256")
    .update(JSON.stringify({ id, c: contributions.map((c) => [c.id, c.body]) }))
    .digest("hex")
    .slice(0, 12);
  return {
    itemId: id,
    kind: item.kind,
    title: item.title,
    domain: item.domain as string,
    contributions,
    ...(itemSummary ? { summary: itemSummary } : {}),
    warnings,
    ...(blocked ? { blocked } : {}),
    ...(folded > 0 ? { foldedObservations: folded } : {}),
    archive,
    token,
    createdAt: new Date().toISOString(),
  };
}

const oneLine = (t: string, n: number) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
};

/** The preview as text, for the confirm dialog / the agent's reply. */
export function renderGraduationPreview(p: GraduationPreview): string {
  const n = p.contributions.length;
  const out: string[] = [`Graduating "${p.title}" (${p.kind}): ${n} contribution${n === 1 ? "" : "s"} for the ${p.domain} knowledge base.`, ""];
  p.contributions.forEach((c, i) => {
    out.push(`${i + 1}. ${c.initiative ? "[initiative] " : c.feature ? "[feature entry] " : ""}${c.title}`);
    out.push(`   ${oneLine(c.summary, 280)}`);
    for (const h of c.history) out.push(`   ${oneLine(h, 240)}`);
  });
  if (p.foldedObservations) out.push("", `Folded ${p.foldedObservations} pending observation(s) into the Record first.`);
  if (p.warnings.length) out.push("", "Warnings:", ...p.warnings.map((w) => `- ${w}`));
  if (p.blocked) out.push("", `Cannot send: ${p.blocked}`);
  const rest = p.archive.length - 1;
  out.push(
    "",
    "The librarian routes each contribution to the entry it is about (or creates one). " +
      `Then ${isDeliverable(p) || isContainerRole(p) ? "it" : "the item"} is marked graduated and archived${rest > 0 ? ` with its ${rest} item(s)` : ""}; history is kept.`,
  );
  return out.join("\n");
}

// ════════════════════════════════════════════════════════════════════════════
// 4 · CONFIRM
// ════════════════════════════════════════════════════════════════════════════

export interface ConfirmedGraduation {
  /** Den topic ids written to the inbox. */
  sent: string[];
  /** Items archived. */
  archived: string[];
  /** Observations that arrived after the preview, folded into the Record and included in what was sent. */
  lateFolded?: number;
}

export interface PreparedGraduation {
  /** The preview to send: the stored one, or distilled again when observations arrived after it. */
  preview: GraduationPreview;
  item: WorkItem;
  all: WorkItem[];
  lateFolded: number;
}

/**
 * The wolf-side steps before a graduation is sent, shared by the direct path and the approval-request path: recheck
 * readiness, fold late observations (distilling again when anything folded), ship the item when it is not complete yet.
 * It writes nothing to the inbox and never graduates or archives: a wolf's worker token cannot, the owner approves.
 * Throws on failure, with nothing sent.
 */
export async function prepareGraduation(opts: {
  client: GraduationClient;
  kb: KbPort;
  roots: KbRoots;
  preview: GraduationPreview;
  /** Ships an item (the caller's runtime folds it into its feature's Outcomes). */
  ship: (id: string) => Promise<unknown>;
  /** Folds what was observed since the preview, before anything is sent or archived. */
  drain?: DrainWork;
  drainTimeoutMs?: number;
  /** Final feature pass (features only, once: the pass carries its own marker). Runs after the drain, before the distill. Never blocks. */
  finalPass?: (featureId: string) => Promise<unknown>;
  /** Needed when the drain folds anything: the entry is distilled again from the updated Record. */
  engine?: Engine;
  today?: string;
  /** Called after the drain, final pass and re-distill, right before the irreversible ship. Throws to stop with nothing shipped. */
  beforeCommit?: () => void;
}): Promise<PreparedGraduation> {
  const { client, roots } = opts;
  let preview = opts.preview;
  if (preview.blocked) throw new Error(`cannot send: ${preview.blocked}`);
  const all = await loadGraduationScope(client, preview.itemId);
  const item = all.find((i) => i.id === preview.itemId);
  if (!item || !readyToGraduate(item, all)) throw new Error(`${(item as WorkItem | undefined)?.title ?? preview.itemId} is no longer ready to graduate`);

  // Anything observed since the preview is folded now; a failure stops here, before anything is shipped or archived.
  const late = await drainFor(opts.drain, item, all, undefined, opts.drainTimeoutMs);
  await finalPassFor(opts.finalPass, item);
  if (late > 0) {
    // The approved text predates those observations: distill again so the entry matches the Record that gets archived.
    if (!opts.engine)
      throw new Error(
        `graduation stopped, nothing archived: ${late} observation(s) arrived after the preview and no model is available to include them. Run it again.`,
      );
    preview = await distillPreview({ client, engine: opts.engine, kb: opts.kb, id: preview.itemId, roots, today: opts.today }, item, all, late);
    if (preview.blocked) throw new Error(`cannot send: ${preview.blocked}`);
  }

  opts.beforeCommit?.();
  if (!isComplete(item)) {
    await opts.ship(item.id as string);
    await client.note(item.id as string, "Shipped for graduation: all tasks complete.");
  }
  return { preview, item, all, lateFolded: late };
}

/** The date the work finished: when it last shipped, else its last update (items folded before `shipped` existed). */
function finishDateOf(item: WorkItem): string {
  return String(item.shipped ?? item.updated ?? item.created).slice(0, 10);
}

/**
 * Send a previewed graduation directly (an owner's own session; a wolf's worker token is refused by the hub, so wolves
 * file an approval request after prepareGraduation instead): prepare, write the contributions to the wolf's inbox,
 * mark the item graduated and archive it with what it contains. Nothing is archived unless every contribution reached
 * the inbox. Throws on failure.
 */
export async function confirmGraduation(opts: {
  client: DirectGraduationClient;
  kb: KbPort;
  roots: KbRoots;
  wolf: string;
  preview: GraduationPreview;
  /** Ships an item (the caller's runtime folds it into its feature's Outcomes). */
  ship: (id: string) => Promise<unknown>;
  /** Folds what was observed since the preview, before anything is sent or archived. */
  drain?: DrainWork;
  drainTimeoutMs?: number;
  /** Final feature pass (features only, once: the pass carries its own marker). Runs after the drain, before the distill. Never blocks. */
  finalPass?: (featureId: string) => Promise<unknown>;
  /** Needed when the drain folds anything: the entry is distilled again from the updated Record. */
  engine?: Engine;
  today?: string;
  session?: string;
}): Promise<ConfirmedGraduation> {
  const { client, roots, wolf } = opts;
  const { preview, item, all, lateFolded: late } = await prepareGraduation(opts);

  // The initiative's contribution is anchored to its work id (routed by that key
  // alone), so it needs no ordering against the subjects: nothing it says can be
  // merged into a subject, and no subject can merge into it.
  // A standing feature's entry is anchored to its item, stored as written and
  // grouped under the initiative's entry, ordered by the date the work was finished.
  const initiative = initiativeOf(item, all);
  // Origin dates for the KB merge: when the work began and when it finished. Without them the contribution would count as changed today.
  const sourceCreated = String(item.created).slice(0, 10);
  const sourceUpdated = finishDateOf(item);
  const sent: string[] = [];
  for (const c of preview.contributions) {
    let failure: string | undefined;
    const written = opts.kb.submit(
      {
        roots,
        wolf,
        denTopicId: c.id,
        change: c.initiative || c.feature ? "merge" : "create",
        ...(c.initiative || c.feature ? { anchor: c.id } : {}),
        ...(c.feature && initiative ? { verbatim: true, group: initiative.id as string, groupDate: sourceUpdated } : {}),
        sourceCreated,
        sourceUpdated,
        ...(c.target && !c.initiative && !c.feature ? { target: c.target } : {}),
        ...(c.source ? { source: c.source } : {}),
        domainHint: preview.domain,
        summary: c.summary,
        body: c.body,
        session: opts.session,
      },
      (why) => {
        failure = why;
      },
    );
    if (failure) throw new Error(failure);
    // `written` is null when the same text was sent before (hash guard): it is already in the inbox or swept.
    void written;
    sent.push(c.id);
  }

  await client.graduate(item.id as string);
  const archived: string[] = [];
  for (const a of archiveSet(item, all)) {
    await client.stage(a.id as string, ARCHIVE_WIRE_STAGE);
    archived.push(a.id as string);
  }
  const rest = archived.length - 1;
  await client.note(item.id as string, `Archived on graduation${rest > 0 ? ` with ${rest} item(s)` : ""}.`);
  return { sent, archived, ...(late > 0 ? { lateFolded: late } : {}) };
}
