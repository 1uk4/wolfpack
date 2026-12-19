// boundary-allow: paths: <opsRoot>/inbox/<wolf>/ (incl. _bad, _processed) and the overflow file in the sender inbox; curate lane state, never <kbBase>/domains.
/**
 * intake — drain all wolf inboxes, parse + validate contributions. Pure code.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseFrontmatter } from "@wolfpack/engine";
import {
  type ParsedContribution,
  ANCHOR_RE,
  contentHash,
  hashHex,
  now,
  safeSegment,
  type KbRoots,
} from "@wolfpack/kb-store/shared";

/** The lane directory (under the ops root) holding `<wolf>/*.md`: the older librarian layout's `inbox`; hubd's is `contributions`. */
export interface LaneOptions {
  lane?: string;
}
export const DEFAULT_LANE = "inbox";

/** List wolf subdirectories under <opsRoot>/<lane>/ (default `inbox`). */
function inboxWolves(opsRoot: string, lane: string = DEFAULT_LANE): string[] {
  const dir = join(opsRoot, lane);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

/** Count pending top-level contributions per wolf (excludes _processed/, _bad/).
 *  Reads directory listings only: no file is opened. */
export function countPending(opsRoot: string, opts: LaneOptions = {}): { total: number; wolves: string[] } {
  const lane = opts.lane ?? DEFAULT_LANE;
  let total = 0;
  const wolves: string[] = [];
  for (const wolf of inboxWolves(opsRoot, lane)) {
    const n = readdirSync(join(opsRoot, lane, wolf)).filter((f) => f.endsWith(".md")).length;
    if (n > 0) {
      total += n;
      wolves.push(`${wolf}(${n})`);
    }
  }
  return { total, wolves };
}

/** Drain every inbox into parsed contributions. A bad file is quarantined; it never fails the drain. */
export function drainInbox(roots: KbRoots, opts: LaneOptions = {}): ParsedContribution[] {
  const lane = opts.lane ?? DEFAULT_LANE;
  const out: ParsedContribution[] = [];
  for (const wolf of inboxWolves(roots.opsRoot, lane)) {
    const dir = join(roots.opsRoot, lane, wolf);
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".md"))) {
      const filePath = join(dir, file);
      try {
        // The sender is the inbox directory, never the frontmatter.
        out.push(parseContribution(filePath, safeSegment(wolf, "inbox directory name")));
      } catch (err) {
        quarantineBad(filePath, err instanceof Error ? err.message : String(err));
      }
    }
  }
  return out;
}

/**
 * Move a malformed inbox file to `<inbox>/<wolf>/_bad/` with a `<file>.reason.txt`
 * sidecar, so it stops being retried and a human can see why.
 */
function quarantineBad(filePath: string, reason: string): void {
  try {
    const dir = join(dirname(filePath), "_bad");
    mkdirSync(dir, { recursive: true });
    const dest = join(dir, basename(filePath));
    renameSync(filePath, dest);
    writeFileSync(`${dest}.reason.txt`, reason + "\n");
    console.warn(`intake: moved ${filePath} to _bad/ — ${reason}`);
  } catch (err) {
    console.warn(`intake: could not quarantine ${filePath} (${reason}): ${err instanceof Error ? err.message : err}`);
  }
}

const list = (v: unknown): string[] | undefined => {
  const out = String(v ?? "").split(",").map((t) => t.trim()).filter((t) => /^[A-Za-z0-9._-]+$/.test(t));
  return out.length ? out : undefined;
};

/** The graduation provenance fields of a contribution's frontmatter (ids only; anything else is dropped). */
function sourceFrom(fields: Record<string, unknown>): ParsedContribution["source"] {
  const feature = list(fields.source_feature)?.[0];
  const tasks = list(fields.source_tasks)?.slice(-50);
  const recordLines = list(fields.source_record_lines)?.slice(-64);
  const scope = String(fields.source_record_lines_scope ?? "") === "record" ? ("record" as const) : undefined;
  return feature || tasks || recordLines ? { ...(feature ? { feature } : {}), ...(tasks ? { tasks } : {}), ...(recordLines ? { recordLines } : {}), ...(scope ? { recordLinesScope: scope } : {}) } : undefined;
}

/** Parse + validate one contribution file (throws on a malformed one). `from` is the sender (the inbox directory). */
export function parseContribution(filePath: string, from: string): ParsedContribution {
  const raw = readFileSync(filePath, "utf-8");
  const { fields, body } = parseFrontmatter(raw);
  if (!fields.den_topic_id) throw new Error("missing den_topic_id");
  const denTopicId = safeSegment(String(fields.den_topic_id), "den_topic_id");

  const content = body.trim();
  const hash = fields.content_hash
    ? String(fields.content_hash)
    : contentHash(content);
  hashHex(hash); // reject a non-hex hash now, before it reaches a file name

  const anchor = fields.anchor ? String(fields.anchor) : undefined;
  if (anchor && !ANCHOR_RE.test(anchor)) throw new Error(`invalid anchor ${JSON.stringify(anchor)}`);

  const group = fields.group ? String(fields.group) : undefined;
  if (group && !ANCHOR_RE.test(group)) throw new Error(`invalid group ${JSON.stringify(group)}`);
  const groupDate = fields.group_date ? String(fields.group_date) : undefined;
  if (groupDate && !/^\d{4}-\d{2}-\d{2}$/.test(groupDate)) throw new Error(`invalid group_date ${JSON.stringify(groupDate)}`);
  // Only an anchored verbatim entry may be grouped; a stray group never steers an ordinary contribution.
  const verbatim = String(fields.verbatim) === "true" && anchor ? true : undefined;
  const grouped = !!(anchor && verbatim);

  return {
    from,
    host: fields.host ? String(fields.host) : undefined,
    denTopicId,
    change: (fields.change as "create" | "merge" | "update") ?? "merge",
    baseHash: fields.base_hash ? String(fields.base_hash) : undefined,
    targets: list(fields.targets)?.filter((t) => /^kb-[A-Za-z0-9-]+$/.test(t)),
    contentHash: hash,
    prevHash:
      fields.prev_hash && String(fields.prev_hash) !== "null"
        ? String(fields.prev_hash)
        : null,
    domainHint: fields.domain_hint ? String(fields.domain_hint) : "",
    sourceCreated: fields.source_created ? String(fields.source_created) : undefined,
    sourceUpdated: fields.source_updated ? String(fields.source_updated) : undefined,
    dateBasis: fields.date_basis
      ? (String(fields.date_basis) as ParsedContribution["dateBasis"])
      : undefined,
    dateConfidence: fields.date_confidence
      ? (String(fields.date_confidence) as ParsedContribution["dateConfidence"])
      : undefined,
    currency: fields.currency
      ? (String(fields.currency) as ParsedContribution["currency"])
      : undefined,
    sourcePath: fields.source_path ? String(fields.source_path) : undefined,
    origin: fields.origin
      ? (String(fields.origin) as ParsedContribution["origin"])
      : undefined,
    // A sender may name the summary ; else the
    // first paragraph of the body.
    anchor: anchor,
    verbatim,
    group: grouped ? group : undefined,
    groupDate: grouped ? groupDate : undefined,
    target: fields.target && /^kb-[A-Za-z0-9-]+$/.test(String(fields.target)) ? String(fields.target) : undefined,
    source: sourceFrom(fields),
    summary: fields.summary ? String(fields.summary) : content.split("\n\n")[0] ?? "",
    session: fields.session ? String(fields.session) : undefined,
    submitted: fields.submitted ? String(fields.submitted) : "",
    submitter: String(fields.submitter) === "operator" ? "operator" : "wolf",
    body: content,
    filePath,
  };
}

/** Put the overflow contribution in the sender's inbox so the next tick routes it as its own item. */
export function requeueOverflow(roots: KbRoots, o: ParsedContribution, lane: string = DEFAULT_LANE): void {
  const dir = join(roots.opsRoot, lane, o.from);
  mkdirSync(dir, { recursive: true });
  const fm = [
    "---",
    `from: ${o.from}`,
    `den_topic_id: ${o.denTopicId}`,
    `content_hash: ${o.contentHash}`,
    "prev_hash: null",
    `domain_hint: ${o.domainHint}`,
    ...(o.submitter === "operator" ? ["submitter: operator"] : []),
    ...(o.sourceUpdated ? [`source_updated: ${o.sourceUpdated}`] : []),
    `summary: ${JSON.stringify(o.summary)}`,
    `submitted: ${now()}`,
    "---",
    "",
    o.body,
    "",
  ].join("\n");
  writeFileSync(join(dir, basename(o.filePath)), fm);
}
