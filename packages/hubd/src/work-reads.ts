/**
 * Work reads for the hub: the state is every work file in the hub's KB copy (`work/*.md` frontmatter) with the hub's own work ledger
 * applied on top, shaped as the protocol's WorkListResponse / WorkRecordResponse. The KB files are seeded as synthetic events in front
 * of the ledger and folded by the one kb fold (`foldWork`), so ledger precedence (stage, unlink, unschedule, delete ...) is the fold's.
 * The shaping is the one in @wolfpack/memory (`work-shape.ts`), shared with the wolf-side reader in @wolfpack/harness.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseFrontmatter } from "@wolfpack/engine";
import { foldWork, isLegacyInboxFile, loadWorkState, readWorkLedger, resolveWorkItem, parseWorkEvent, readWorkRevisions, type WorkEvent, type WorkItem, roleOfWorkKind } from "@wolfpack/kb/client";
import { cachedWorkState } from "./work-state.js";
import { workDir, workLedgerFile, type KbRoots } from "@wolfpack/kb/shared";
import { shapeWorkList, shapeWorkRecord, toWorkChild } from "@wolfpack/memory";
import { formatEtag, ifMatchHolds, parseIfMatch, type WorkListResponse, type WorkRecordResponse } from "@wolfpack/protocol";
import { HubError } from "./errors.js";

export { CHILDREN_CAP, LOG_TAIL } from "@wolfpack/memory";

type Item = WorkItem;

/** The kb DomainId shape (lower-case alphanumerics and inner hyphens): no dot, slash or backslash, so no path escape. Checked before any path is built from a domain. */
export const DOMAIN_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Parsed KB work files by path, valid while mtime+size match. Cached items are shared between calls: READ-ONLY (shallow-frozen). */
const fileCache = new Map<string, { sig: string; item: Item | null; inbox?: string }>();
/** Merged state per (kb root, domain), keyed by the dir's per-file signatures plus the ledger's size+mtime. Read-only like the items. */
const stateCache = new Map<string, { sig: string; state: Map<string, Item> }>();
const warned = new Set<string>();

function warnOnce(key: string, msg: string): void {
  if (warned.has(key)) return;
  if (warned.size > 5000) warned.clear();
  warned.add(key);
  console.warn(`hubd: work reads: ${msg}`);
}

function sigOf(path: string): string | undefined {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return undefined;
  }
}

function assertDomain(domain: string): void {
  if (!DOMAIN_RE.test(domain)) throw new HubError("invalid_request", "domain must be lower-case letters, digits and hyphens");
}

/** One work file's parsed entry, from the cache while mtime+size match. Undefined on a read/parse error (not cached). */
function readFileEntry(roots: KbRoots, domain: string, f: string, path: string, sig: string): { sig: string; item: Item | null; inbox?: string } | undefined {
  let hit = fileCache.get(path);
  if (hit && hit.sig === sig) return hit;
  let item: Item | null = null;
  let inbox: string | undefined;
  try {
    item = (resolveWorkItem(roots, domain, f.slice(0, -3))?.item as Item | undefined) ?? null;
    if (!item) {
      // An old Inbox container file is not an item any more (F7-4); remember its id so its children read as top level.
      if (isLegacyInboxFile(readFileSync(path, "utf-8"))) inbox = f.slice(0, -3);
      else warnOnce(`${path}@${sig}`, `skipping ${f}: not a work item`);
    } else Object.freeze(item);
  } catch (e) {
    warnOnce(`${path}@${sig}`, `skipping ${f}: ${(e as Error).message}`);
    return undefined;
  }
  hit = { sig, item, ...(inbox ? { inbox } : {}) };
  fileCache.set(path, hit);
  return hit;
}

/** The KB copy's work items for a domain. `cacheable` is false when the dir is absent or any file could not be read (errors are never cached). */
function kbItems(roots: KbRoots, domain: string): { items: Item[]; sig: string; cacheable: boolean } {
  const dir = workDir(roots, domain);
  let names: string[];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  } catch {
    return { items: [], sig: "", cacheable: false };
  }
  const items: Item[] = [];
  const sigs: string[] = [];
  const seen = new Set<string>();
  const inboxIds = new Set<string>();
  let cacheable = true;
  for (const f of names) {
    const path = join(dir, f);
    const sig = sigOf(path);
    if (sig === undefined) { cacheable = false; continue; } // vanished mid-scan
    seen.add(path);
    sigs.push(`${f}:${sig}`);
    const hit = readFileEntry(roots, domain, f, path, sig);
    if (!hit) { cacheable = false; continue; } // a read/parse error is not cached: the next call retries
    if (hit.inbox) inboxIds.add(hit.inbox);
    if (hit.item && hit.item.domain === domain) items.push(hit.item);
  }
  if (inboxIds.size > 0) {
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      if (it.partOf && inboxIds.has(it.partOf as string)) items[i] = Object.freeze({ ...it, partOf: null }) as Item;
    }
  }
  const prefix = dir + "/";
  for (const k of fileCache.keys()) if (k.startsWith(prefix) && !seen.has(k)) fileCache.delete(k);
  return { items, sig: sigs.join("|"), cacheable };
}

/** A file item as events (`by` stamps them, e.g. the import's seed marker): created, then its links / graduation / summary / schedule / standing, all before the ledger's events. */
export function seedEvents(it: Item, by?: string): WorkEvent[] {
  const day = (d: string) => `${d} 00:00`;
  const raw: object[] = [
    { type: "work.created", id: it.id, at: day(it.created), kind: it.kind, domain: it.domain, title: it.title, assignee: it.assignee, area: it.area ?? null, partOf: it.partOf ?? null, successCriteria: it.successCriteria ?? null, stage: it.stage },
  ];
  for (const t of it.dependsOn ?? []) raw.push({ type: "work.linked", id: it.id, at: day(it.updated), rel: "depends_on", target: t });
  for (const t of it.blocks ?? []) raw.push({ type: "work.linked", id: it.id, at: day(it.updated), rel: "blocks", target: t });
  if (it.summary) raw.push({ type: "work.summarized", id: it.id, at: day(it.updated), summary: it.summary });
  if (it.scheduledFor) raw.push({ type: "work.scheduled", id: it.id, at: day(it.updated), scheduledFor: it.scheduledFor, durationMinutes: it.durationMinutes ?? null });
  if (it.standing) raw.push({ type: "work.standing", id: it.id, at: day(it.updated), standing: true });
  if (it.graduated) raw.push({ type: "work.graduated", id: it.id, at: day(it.graduated) });
  if (it.archived) raw.push({ type: "work.archived", id: it.id, at: day(it.updated) });
  const out: WorkEvent[] = [];
  for (const r of raw) {
    const e = parseWorkEvent(by ? { ...r, by } : r);
    if (!e) {
      if ((r as { type: string }).type === "work.created") return []; // the item itself is invalid: no seed at all
      continue; // a bad optional field drops just that field
    }
    out.push(e);
  }
  return out;
}

/**
 * The work state for one domain. Items the ledger never mentions are the file's item as-is; items it touches are the fold of
 * (file seed events + ledger events), so the ledger wins on every field it sets, a ledger delete hides the item, and a ledger
 * `work.created` for an id that also has a file replaces it. Ledger-only items are listed too.
 */
export function loadMergedWorkState(roots: KbRoots, domain: string): Map<string, Item> {
  assertDomain(domain);
  const { items: kb, sig, cacheable } = kbItems(roots, domain);
  const key = `${roots.kbBase}\0${roots.denLocal}\0${domain}`;
  const lsig = sigOf(workLedgerFile(roots)) ?? "none";
  const fullSig = `${sig}#${lsig}`;
  const cached = cacheable ? stateCache.get(key) : undefined;
  if (cached && cached.sig === fullSig) return cached.state;

  const ledger = readWorkLedger(roots);
  const touched = new Set<string>(ledger.map((e) => e.id as string));
  const files = new Map<string, Item>();
  const seeds: WorkEvent[] = [];
  for (const it of kb) {
    const ev = seedEvents(it);
    try {
      foldWork(ev); // one bad seed must not sink the list
    } catch (e) {
      warnOnce(`seed:${it.id}`, `skipping ${it.id}: ${(e as Error).message}`);
      continue;
    }
    if (ev.length === 0) { warnOnce(`seed:${it.id}`, `skipping ${it.id}: invalid work item`); continue; }
    seeds.push(...ev);
    files.set(it.id as string, it);
  }
  let folded: Map<string, Item>;
  try {
    folded = foldWork([...seeds, ...ledger]) as Map<string, Item>;
  } catch (e) {
    warnOnce("fold", `ledger fold failed, serving the KB copy only: ${(e as Error).message}`);
    folded = foldWork(seeds) as Map<string, Item>;
    touched.clear();
  }
  const state = new Map<string, Item>();
  for (const [id, f] of folded) {
    if (f.domain !== domain) continue;
    const file = files.get(id as string);
    state.set(id as string, file && !touched.has(id as string) ? file : Object.freeze(f));
  }
  if (cacheable) stateCache.set(key, { sig: fullSig, state });
  return state;
}

/**
 * `loadMergedWorkState` off the request's turn: it yields to the event loop first, so a caller reading several domains (the KB graph)
 * lets other requests through between domains. Each domain's read is still the mtime-cached sync one; only a cold domain pays for the files.
 */
const inflight = new Map<string, Promise<Map<string, Item>>>();
export function loadMergedWorkStateAsync(roots: KbRoots, domain: string): Promise<Map<string, Item>> {
  const key = `${roots.kbBase}\0${roots.denLocal}\0${domain}`;
  let p = inflight.get(key);
  if (!p) {
    p = warmThenLoad(roots, domain).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}
const WARM_BATCH = 20;
async function warmThenLoad(roots: KbRoots, domain: string): Promise<Map<string, Item>> {
  assertDomain(domain);
  // Cold files are parsed a batch at a time with a yield between batches (stat is async), so one cold domain never holds the loop for all its files.
  const dir = workDir(roots, domain);
  let names: string[] = [];
  try { names = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort(); } catch { /* absent dir: the sync read answers */ }
  for (let i = 0; i < names.length; i += WARM_BATCH) {
    for (const f of names.slice(i, i + WARM_BATCH)) {
      const path = join(dir, f);
      let sig: string;
      try { const st = await stat(path); sig = `${st.mtimeMs}:${st.size}`; } catch { continue; }
      readFileEntry(roots, domain, f, path, sig);
    }
    await new Promise<void>((r) => setImmediate(r));
  }
  return loadMergedWorkState(roots, domain);
}

export function listWorkItems(roots: KbRoots, domain: string, includeGraduated: boolean, keep: (i: Item) => boolean = () => true): WorkListResponse {
  return { items: shapeWorkList([...loadMergedWorkState(roots, domain).values()].filter(keep), domain, includeGraduated) };
}

export interface WorkListQuery {
  /** Narrow to these ids (full work ids), answered in this order; unknown ids are skipped. */
  ids?: readonly string[];
  stage?: string;
  assignee?: string;
  partOf?: string;
  kind?: string;
  /** The item's `area` field (the list shape does not carry it, so it narrows before shaping). */
  area?: string;
  /** Keep archived and graduated items (the default list leaves them out). */
  includeArchived: boolean;
}
/** Most ids one `GET /v1/work?ids=` may name. */
export const WORK_LIST_MAX_IDS = 200;

/** The list over several domains with the item filters of `GET /v1/work` (ids, stage, assignee, partOf, archived). */
export function queryWorkItems(roots: KbRoots, domains: readonly string[], q: WorkListQuery): WorkListResponse {
  const keep = (i: Item) => (q.kind === undefined || i.kind === q.kind) && (q.area === undefined || (i as { area?: string | null }).area === q.area);
  let items = domains.flatMap((d) => listWorkItems(roots, d, q.includeArchived, keep).items);
  if (q.ids) {
    const byId = new Map(items.map((i) => [i.id, i]));
    items = [...new Set(q.ids)].flatMap((id) => { const it = byId.get(id); return it ? [it] : []; });
  }
  items = items.filter((i) => (q.stage === undefined || i.stage === q.stage) && (q.assignee === undefined || i.assignee === q.assignee) && (q.partOf === undefined || i.partOf === q.partOf));
  return { items };
}

/** The item's revision: folded from the ledger (never read from the .md copy). An item the ledger has no events for (a seed or legacy .md) is at 1 until its first write. */
function ledgerRevision(roots: KbRoots, item: Item): number {
  return readWorkRevisions(roots).get(item.id as string) ?? 1;
}

/**
 * One read of the item's file: the body with its generated `## Log` section kept (resolveWorkItem strips it, and the record's log
 * tail needs it) and the item's revision, which comes from the LEDGER (never from the file's frontmatter copy).
 */
function readItemFile(roots: KbRoots, item: Item): { body: string; revision: number } {
  try {
    const raw = readFileSync(join(workDir(roots, item.domain as string), `${item.id}.md`), "utf-8");
    return { body: parseFrontmatter(raw).body.trim(), revision: ledgerRevision(roots, item) };
  } catch {
    return { body: resolveWorkItem(roots, item.domain as string, item.id as string)?.body ?? "", revision: ledgerRevision(roots, item) };
  }
}

/**
 * The hub's epoch: a short random id in `<dataDir>/work-epoch`, OUTSIDE kb/base (so export does not carry it), created when missing.
 * `hubd import` restores into a data dir with no such file, so every import starts a new epoch. It prefixes the ETag, so an If-Match
 * read before a restore from an older archive can never match the restored store.
 */
const epochs = new Map<string, string>();
export function workEpoch(roots: KbRoots): string {
  const file = join(roots.denLocal, "work-epoch");
  const known = epochs.get(file);
  if (known) return known;
  let epoch: string;
  try {
    epoch = readFileSync(file, "utf-8").trim();
    if (!/^[0-9a-f]{8}$/.test(epoch)) throw new Error("bad epoch");
  } catch {
    epoch = randomBytes(4).toString("hex");
    mkdirSync(roots.denLocal, { recursive: true });
    writeFileSync(file, epoch + "\n");
  }
  epochs.set(file, epoch);
  return epoch;
}

/**
 * The ETag is `<epoch>.<revision>`: THE value for If-Match. The `revision` integer in the read shape is informational; clients echo the etag.
 * Legacy: before revisions the etag was a body hash; assertIfMatch still accepts one from a client that read it before the upgrade.
 */
function etagOf(roots: KbRoots, revision: number): string {
  return formatEtag(workEpoch(roots), revision);
}

/** The legacy etag: the first 16 hex chars of the sha-256 of the item's file body. It cannot see a stage or field-only change. */
export function etagOfBody(body: string): string {
  return createHash("sha256").update(body).digest("hex").slice(0, 16);
}

/** The current etag (and plain revision) of an already-loaded work item, from one file read. */
export function etagOfItem(roots: KbRoots, item: WorkItem): { etag: string; revision: number } {
  const { revision } = readItemFile(roots, item as Item);
  return { etag: etagOf(roots, revision), revision };
}

export function workEtag(roots: KbRoots, id: string): string | undefined {
  const item = cachedWorkState(roots).get(id as never);
  return item ? etagOf(roots, readItemFile(roots, item as Item).revision) : undefined;
}

/**
 * Throws 409 conflict (details.etag = the current etag) when `ifMatch` is given and is not the item's current etag. Call inside the write queue.
 * TODO(F18): a stale If-Match becomes 412 precondition_failed at cutover (06-contract.md); it is 409 conflict until then.
 * TODO(F18): remove the body-hash fallback below.
 */
export function assertIfMatch(roots: KbRoots, id: string, ifMatch: string | undefined): void {
  if (ifMatch === undefined) return;
  const item = cachedWorkState(roots).get(id as never);
  if (!item) return;
  const { body, revision } = readItemFile(roots, item as Item);
  const current = etagOf(roots, revision);
  const wanted = parseIfMatch(ifMatch); // the protocol grammar: <epoch>.<revision> (quotes optional) or *
  if (wanted && ifMatchHolds(wanted, { epoch: workEpoch(roots), revision })) return;
  if (/^[0-9a-f]{16}$/.test(ifMatch) && etagOfBody(body) === ifMatch) {
    console.warn(`hubd: ${id}: If-Match matched by the legacy body-hash etag (pre-upgrade client); it gives no protection against stage or field-only changes`);
    return;
  }
  throw new HubError("conflict", `work item ${id} changed since it was read (etag ${current})`, { etag: current });
}

/** Parses an If-Match header value (quotes and a weak prefix stripped); undefined when absent. */
export function ifMatchOf(header: string | string[] | undefined): string | undefined {
  return typeof header === "string" && header.trim() ? header.trim().replace(/^W\//, "").replace(/^"|"$/g, "") : undefined;
}

/** Undefined when the item is unknown. */
export function readWorkRecordFor(roots: KbRoots, id: string): WorkRecordResponse | undefined {
  // The domain is the id's middle segment; this assumes domains contain no hyphen (work ids are work-<alnum domain>-<7 id>, see WorkId).
  const domain = /^work-([a-z0-9]+)-/.exec(id)?.[1];
  if (!domain) return undefined;
  const all = loadMergedWorkState(roots, domain);
  const item = all.get(id);
  if (!item) return undefined;
  const listed = roleOfWorkKind(String(item.kind)) === "deliverable" ? [...all.values()].filter((c) => c.partOf === item.id).map(toWorkChild) : undefined;
  const { body, revision } = readItemFile(roots, item);
  return { ...shapeWorkRecord(item, body, listed), etag: etagOf(roots, revision), revision };
}
