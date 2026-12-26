/**
 * POST /v1/contributions: wolves hand their promote/crawl deltas to the hub. The contribution is validated with the kb
 * `ContributionSchema`, serialised with the kb's own `renderContribution` (so the file is byte-identical to a wolf-side inbox file)
 * and re-read with the kb intake parser (`parseContribution`) from a temp file before it is stored. Single-line fields may not
 * contain a line break (frontmatter injection), and the re-read values must equal the submitted ones. Anything that fails is
 * quarantined in the wolf's `_bad/` (bounded: truncated raw body, deduped by its hash, capped per lane) with a reason.
 */
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { ContributionBodySchema, SECRET_REFUSAL_REASON, describeContributionIssues, type Actor } from "@wolfpack/protocol";
import { ContributionSchema, contentHash, isSafeSegment, safeToKeep, secretFindings, type Contribution } from "@wolfpack/kb-store/shared";
import { contributionFileName, renderContribution } from "@wolfpack/kb-store/client";
import { parseContribution } from "@wolfpack/kb-curate/librarian";
import { contributionsRoot } from "../../ports/layout.js";
import { createSyncFilePort, fsyncFileAsync, removeFileAsync, removeStaleInSubdirs, type SyncFilePort } from "../../ports/sync-files.js";

/** Largest accepted request body. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Largest raw body copy kept in `_bad/`. */
export const MAX_QUARANTINE_BYTES = 64 * 1024;
/** Most quarantined submissions kept per lane; past it a rejection is logged, not stored. */
export const MAX_BAD_PER_LANE = 500;

/** Lane (wolf) names: lowercase, start alphanumeric (never `_bad` / `_processed`), safe path segment. */
const LANE_NAME = /^[a-z0-9][a-z0-9._-]*$/;
const REASON_MAX = 300;

export class ContributionError extends Error {
  constructor(
    readonly code: "invalid_request" | "forbidden",
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super(message);
  }
}

export interface SubmittedBody {
  /** The full raw request text. */
  text: string;
  json: Record<string, unknown>;
}

/**
 * Read the request body as a JSON object. An oversize body (by Content-Length, or counted while streaming) is refused and the
 * connection closed after the response, so the rest of it is not read.
 */
export async function readJsonObject(req: IncomingMessage, res: ServerResponse): Promise<SubmittedBody> {
  const tooLarge = (): never => {
    res.setHeader("Connection", "close");
    res.once("finish", () => req.destroy());
    throw new ContributionError("invalid_request", `request body too large (max ${MAX_BODY_BYTES} bytes)`);
  };
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY_BYTES) tooLarge();
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ContributionError("invalid_request", "request body is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ContributionError("invalid_request", "request body must be a JSON object");
  return { text, json: parsed as Record<string, unknown> };
}

/** Keep a bounded copy of a rejected submission: truncated raw body named by the sha256 of the FULL body (so a repeat is not stored twice). */
function quarantine(files: SyncFilePort, laneRoot: string, wolf: string, text: string, reason: string): void {
  try {
    const dir = join(laneRoot, wolf, "_bad");
    files.ensureDir(dir);
    const sha = createHash("sha256").update(text, "utf-8").digest("hex");
    const file = join(dir, `${sha}.raw`);
    if (files.exists(file)) return;
    if (files.list(dir).filter((f) => f.endsWith(".raw")).length >= MAX_BAD_PER_LANE) {
      console.warn(`hubd: ${wolf}/_bad is full (${MAX_BAD_PER_LANE}); not storing a rejected contribution (${reason.slice(0, 120)})`);
      return;
    }
    const buf = Buffer.from(text, "utf-8");
    const kept =
      buf.length > MAX_QUARANTINE_BYTES ? `${buf.subarray(0, MAX_QUARANTINE_BYTES).toString("utf-8")}\n[truncated: ${buf.length} bytes in total]` : text;
    files.writeText(file, safeToKeep(kept)); // never keep a possible secret in _bad/ (the kept piece is <= 64 KiB, within the scan cap)
    files.writeText(`${file}.reason.txt`, `${reason}\nsha256: ${sha}\nbytes: ${buf.length}\n`);
  } catch (e) {
    console.warn(`hubd: could not quarantine a contribution (${reason.slice(0, 120)}): ${e instanceof Error ? e.message : e}`);
  }
}

export interface StoredContribution {
  id: string;
  wolf: string;
  duplicate: boolean;
}

/** Every string below the top level except `body` (which is not frontmatter) that contains a line break. */
function lineBreakIn(c: Contribution): string | undefined {
  const walk = (v: unknown, path: string): string | undefined => {
    if (typeof v === "string") return /[\r\n]/.test(v) ? path : undefined;
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${path}[${i}]`)).find(Boolean);
    if (v && typeof v === "object")
      return Object.entries(v)
        .map(([k, x]) => walk(x, `${path}.${k}`))
        .find(Boolean);
    return undefined;
  };
  for (const [k, v] of Object.entries(c))
    if (k !== "body") {
      const hit = walk(v, k);
      if (hit) return hit;
    }
  return undefined;
}

function syncDir(files: SyncFilePort, dir: string): void {
  try {
    files.syncDir(dir);
  } catch {
    /* some platforms cannot fsync a directory */
  }
}

/** The one directory fsync of a batch of `storeContribution` calls made with `pendingDirSync`. */
export function syncContributionDirs(dirs: Iterable<string>, files: SyncFilePort = createSyncFilePort()): void {
  for (const dir of dirs) syncDir(files, dir);
}

const shorten = (v: unknown) => JSON.stringify(String(v)).slice(0, 60);

/** Validate + store one (`allowedDomains`: the sending wolf's subscriptions, if known; a domain_hint outside them is refused and quarantined) contribution submitted by `actor`. Throws ContributionError (invalid_request) when rejected. */
export function storeContribution(
  dataDir: string,
  actor: Actor,
  submitted: SubmittedBody,
  inboxRoot?: string,
  allowedDomains?: readonly string[],
  roleRefusal?: (wolf: string, domainHint: string) => string | undefined,
  deps: {
    files?: SyncFilePort;
    /** A batch caller: the lane dir is added here instead of fsynced per file; it calls `syncContributionDirs` once after the batch. */ pendingDirSync?: Set<string>;
  } = {},
): StoredContribution {
  const files = deps.files ?? createSyncFilePort();
  const laneRoot = inboxRoot ?? contributionsRoot(dataDir);
  const raw = submitted.json;
  if (actor.kind !== "wolf" && actor.kind !== "operator")
    throw new ContributionError("invalid_request", "contributions are submitted by a wolf or an operator");
  // Lane: a wolf's own; an operator's is the `from` it names (it may submit for any wolf).
  const named = typeof raw.from === "string" ? raw.from : undefined;
  if (actor.kind === "wolf" && named !== undefined && named !== actor.id) {
    throw new ContributionError("invalid_request", `a wolf may only submit as itself (actor ${shorten(actor.id)}, from ${shorten(named)})`);
  }
  const wolf = actor.kind === "wolf" ? actor.id : (named ?? "");
  if (!isSafeSegment(wolf) || !LANE_NAME.test(wolf)) {
    throw new ContributionError("invalid_request", `bad wolf name ${shorten(wolf)} (lowercase letters, digits, . _ -; must not start with _ or .)`);
  }
  const reject = (reason: string): never => {
    quarantine(files, laneRoot, wolf, submitted.text, reason);
    throw new ContributionError("invalid_request", `malformed contribution: ${reason}`);
  };

  // One strict schema shared with the SDK and the outbox (protocol). An update's diff in `body` (the old form) is mapped to `diff`; the stored `body` of an update stays the diff.
  const typed = ContributionBodySchema.safeParse(raw);
  if (!typed.success) return reject(describeContributionIssues(typed.error).slice(0, REASON_MAX));
  // `submitter` is accepted (the file feeders send it) and dropped: the hub derives it from the acting identity below.
  const { submitter: _ignored, ...typedFields } = typed.data;
  const parsed = ContributionSchema.safeParse(typedFields);
  if (!parsed.success)
    return reject(
      parsed.error.issues
        .map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`)
        .join("; ")
        .slice(0, REASON_MAX),
    );
  const c = parsed.data;
  if (c.from !== wolf) return reject(`from ${shorten(c.from)} does not match the lane ${shorten(wolf)}`);
  // NOT A SECURITY BOUNDARY: `origin` is set by the sender, so "crawl-only refusal" guards against ACCIDENTS (a crawl that swept up a credential),
  // not against a sender that leaves `origin` out: that one only gets the warning below. Refusing non-crawl contributions too is a follow-up task.
  // Secret check (seam: work-wolfpack-VO2wX3I), after the actor is authorized and the contribution validated. EVERY string of the validated
  // contribution is scanned (it is what gets stored), not only body/summary. Crawl contributions are refused (the owner's no-override rule);
  // others only log, until the pattern is calibrated. The answer names the field and pattern and a short hash of the topic id, never a value
  // and never the (caller-supplied) topic id itself.
  const flagged = secretFindings(c);
  if (flagged.length) {
    const ref = createHash("sha256").update(c.denTopicId).digest("hex").slice(0, 8);
    const list = flagged.map((f) => `${f.field} (${f.pattern})`).join(", ");
    if (c.origin === "crawl") {
      console.warn(`hubd: refused crawl contribution ${wolf}/${ref}: possible secret in ${list.slice(0, 300)}`);
      throw new ContributionError(
        "invalid_request",
        `contribution rejected: possible secret in ${list.slice(0, 300)} (entry ref ${ref}). Edit the entry or leave it out of the release.`,
        { reason: SECRET_REFUSAL_REASON, ref, field: flagged[0]!.field, pattern: flagged[0]!.pattern },
      );
    }
    console.warn(
      `hubd: possible secret in ${wolf} contribution ${isSafeSegment(c.denTopicId) ? c.denTopicId.slice(0, 80) : ref}: ${list.slice(0, 300)} (stored; only crawl contributions are refused)`,
    );
  }
  const lb = lineBreakIn(c);
  if (lb) return reject(`${lb} contains a line break`);
  // An update's body is a diff; its contentHash is the hash of the full new body, which the hub never sees.
  if (c.change !== "update" && c.contentHash !== contentHash(c.body)) return reject("contentHash does not match the body");
  if (c.change === "update" && (!c.baseHash || !c.targets?.length)) return reject("an update needs baseHash and targets");
  // Role check, after the shape checks (a malformed submission is a 400 and quarantined, whoever sent it). Typed 403; a well-formed refusal stores nothing.
  // An operator is the owner and is never refused.
  if (actor.kind === "wolf") {
    const refusal = roleRefusal?.(wolf, c.domainHint);
    if (refusal) throw new ContributionError("forbidden", `contribution refused: ${refusal}`, { reason: "no_contribute_role" });
  }
  // Defence in depth: the wolf side filters too. Only checked when the hub knows the wolf's subscriptions (non-empty list).
  if (allowedDomains?.length && !allowedDomains.includes(c.domainHint)) {
    return reject(`domain_hint ${shorten(c.domainHint)} is not one of the wolf's subscribed domains [${allowedDomains.join(", ").slice(0, 100)}]`);
  }

  let name: string;
  try {
    name = contributionFileName(c.denTopicId, c.contentHash);
  } catch (e) {
    return reject((e instanceof Error ? e.message : String(e)).slice(0, REASON_MAX));
  }
  const dir = join(laneRoot, wolf);
  files.ensureDir(dir);
  // Idempotent on (topic, content hash): already pending, or already handled by the curator.
  if (files.exists(join(dir, name)) || files.exists(join(dir, "_processed", name))) return { id: name, wolf, duplicate: true };

  const tmp = join(dir, `.${name}.${randomBytes(4).toString("hex")}.tmp`); // not *.md: the intake never lists it
  try {
    // The submitter kind rides in the file (an operator is the owner and is not role-gated at intake; a file without the line is a wolf's).
    const text = renderContribution(c);
    files.createFsynced(tmp, actor.kind === "operator" ? text.replace(/^(---\nfrom: [^\n]*\n)/, "$1submitter: operator\n") : text, 0o644); // durable before it can become visible under its final name
    let back;
    try {
      back = parseContribution(tmp, wolf); // what the curator's intake will do
    } catch (e) {
      return reject(`intake would reject it: ${(e instanceof Error ? e.message : String(e)).slice(0, REASON_MAX)}`);
    }
    // What intake reads must be what was submitted (a value the frontmatter cannot carry faithfully is refused, not stored altered).
    const want: Record<string, unknown> = {
      from: c.from,
      denTopicId: c.denTopicId,
      contentHash: c.contentHash,
      domainHint: c.domainHint,
      change: c.change,
      prevHash: c.prevHash,
      baseHash: c.baseHash,
      target: c.target,
      anchor: c.anchor,
      verbatim: c.verbatim && c.anchor ? true : undefined,
      host: c.host,
      session: c.session,
      origin: c.origin,
      sourcePath: c.sourcePath,
      submitter: actor.kind === "operator" ? "operator" : "wolf",
    };
    for (const [k, v] of Object.entries(want)) {
      if ((back as unknown as Record<string, unknown>)[k] !== v)
        return reject(`${k} does not survive the contribution file format (read back ${shorten((back as unknown as Record<string, unknown>)[k])})`);
    }
    files.rename(tmp, join(dir, name));
    if (deps.pendingDirSync) deps.pendingDirSync.add(dir);
    else syncDir(files, dir);
  } finally {
    files.remove(tmp);
  }
  return { id: name, wolf, duplicate: false };
}

/** Contribution files already written and fsynced off the event loop (`stageContributions`), waiting for the synchronous write to rename them into place. */
export interface StagedContributions {
  /** A file port for `storeContribution`: a durable write of text that was staged becomes a rename of the staged file; anything else is written as before. */
  readonly files: SyncFilePort;
  /** Remove every staged file that was not consumed. Always call it when the write is over, whatever its outcome. */
  discard(): void;
}

/** Staged files older than this belong to a crashed or abandoned write: the sweep removes them. */
const STALE_STAGED_MS = 10 * 60_000;
const STAGED_TMP = /^\..+\.[0-9a-f]+\.tmp$/;

/**
 * Remove stale `.<name>.<rand>.tmp` files in the lanes of `laneRoot` (a staged write whose process died before `discard`). Best effort, never throws,
 * off the event loop. Runs at hubd startup and at each staging, so a crash leaves files for at most one interval plus the next intake.
 */
export function sweepStagedContributions(laneRoot: string, nowMs: number = Date.now(), maxAgeMs: number = STALE_STAGED_MS): Promise<number> {
  return removeStaleInSubdirs(laneRoot, STAGED_TMP, nowMs, maxAgeMs);
}

/**
 * Stage a set of contributions before the synchronous work write: validate and write each one to a hidden `.<name>.<rand>.tmp` file in
 * its lane (never `*.md`, so the curator's intake does not list it), then fsync them with fs.promises, off the loop. The write then
 * runs the same `storeContribution` calls with `.files`, whose fsynced create renames the staged file instead of writing and syncing.
 * Staging never throws: on any failure the staged files are removed and the set is returned empty, so the write does everything itself
 * and reports the real error.
 */
export async function stageContributions(dataDir: string, actor: Actor, set: SubmittedBody[], inboxRoot?: string): Promise<StagedContributions> {
  await sweepStagedContributions(inboxRoot ?? contributionsRoot(dataDir));
  const real = createSyncFilePort();
  const byText = new Map<string, string[]>(); // text -> staged files (two contributions can have the same text)
  const written: string[] = [];
  const discard = (): void => {
    // A staged file still here was never consumed by the write (its text differed, e.g. a changed timestamp): the fast path missed, the write did the work itself.
    if (written.length > 0) console.warn(`[contributions] ${written.length} staged contribution file(s) were not used by the write (fast path missed)`);
    for (const f of written.splice(0)) real.remove(f);
    byText.clear();
  };
  try {
    const capture: SyncFilePort = {
      ...real,
      createFsynced(path, text, mode) {
        real.writeText(path, text);
        real.chmod(path, mode);
        written.push(path);
        byText.set(text, [...(byText.get(text) ?? []), path]);
      },
      rename() {
        /* staged, not delivered */
      },
      remove() {
        /* the staged file is the point */
      },
    };
    const pendingDirSync = new Set<string>();
    for (const submitted of set) storeContribution(dataDir, actor, submitted, inboxRoot, undefined, undefined, { files: capture, pendingDirSync });
    for (const f of written) {
      await fsyncFileAsync(f);
    }
  } catch {
    for (const f of written.splice(0)) await removeFileAsync(f);
    byText.clear();
  }
  const files: SyncFilePort = {
    ...real,
    createFsynced(path, text, mode) {
      const list = byText.get(text);
      const staged = list?.find((f) => real.exists(f));
      if (list && staged) {
        list.splice(list.indexOf(staged), 1);
        real.rename(staged, path);
        const i = written.indexOf(staged);
        if (i >= 0) written.splice(i, 1);
        return;
      }
      real.createFsynced(path, text, mode);
    },
  };
  return { files, discard };
}
