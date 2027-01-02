// The helper keeps one version line, so at most one signed change is under way, saved before it goes out and repeated unchanged.
import { randomUUID, sign } from "node:crypto";
import { canonicalJson, signedText, StatementSchema, type Statement } from "@wolfpack/protocol/helper";
import type { HelperAckBody, HelperDeliveryResponse } from "@wolfpack/protocol/helper-link";
import type { HelperRefusalCode } from "@wolfpack/protocol";
import type { HelperSigningKey } from "../../adapters/helper-key.js";
import { covers, LIFETIME, outstanding, takeBlocksWish, type BlockList } from "./helper-blocks.js";
import type { HelperRecord } from "./helper-store.js";

const RETRY_AFTER = 5 * 60_000;
const SEEN_MAX = 256;
export const HELPER_QUEUE_MAX = 64;
const MARKS_MAX = 64;
// The helper could not say: asked again, never an outcome.
const NO_ANSWER: HelperRefusalCode[] = ["unsaved", "internal", "not-ready"];

type Change = Statement["change"];

export interface Wish {
  changeId: string;
  user: string;
  wolf?: string;
  change: Change;
  sealed?: string;
  deviceId: string;
  narrow: boolean;
  at: number;
  askId?: string;
  until?: number;
}
export type Flight = Wish & { version: number; expiresAt: number; statement: string; signature: string };
export type Accepted = Omit<Flight, "sealed">;
export interface Held {
  user: string;
  service: string;
  wolf?: string;
  gone?: true;
  /** A key was signed or applied since the last status, so a removal reported now may be older than it. */
  newKey?: true;
  /** The private origin of the last key the helper took, empty for none. */
  origin?: string;
  keySha?: string;
  deviceId?: string;
  refused?: HelperRefusalCode;
  retryAt?: number;
}

export interface Outcome {
  user: string;
  change: Change;
  result: "applied" | "waiting" | HelperRefusalCode;
  superseded?: Accepted[];
  version?: number;
  askId?: string;
}

// Undefined when it cannot be told, so that an unreadable file disconnects nothing.
export type Stands = (user: string, service: string, wolf?: string) => boolean | undefined;

const serviceOf = (change: Change): string | undefined => ("service" in change ? change.service : undefined);
const isFor = (e: { user: string; change: Change }, user: string, service: string) => e.user === user && serviceOf(e.change) === service;
const toolsOf = (change: Change): string[] => (change.kind === "rules" ? change.rules.map((r) => r.tool) : []);
const newId = () => `ch-${randomUUID()}`;

export const notOff = (record: HelperRecord, user: string, service: string, tools?: Set<string>) => {
  const left = record.refusedOff?.filter((r) => r.user !== user || r.service !== service || (tools && !tools.has(r.tool)));
  if (left?.length) record.refusedOff = left;
  else delete record.refusedOff;
};

type Asked = Pick<Wish, "user" | "change" | "narrow">;

// What takes access away is replaced only by Off or by the same rule; anything else waits behind it.
function leftOf(older: Asked, newer: Asked): Change | undefined {
  const { change, user } = older;
  const next = newer.change;
  if (change.kind !== next.kind || !isFor(newer, user, serviceOf(change)!)) return change;
  if (change.kind !== "rules" || next.kind !== "rules") return undefined;
  const replaced = (o: (typeof change.rules)[number]) =>
    next.rules.some((n) => n.tool === o.tool && (!older.narrow || (newer.narrow && (n.mode === "off" || canonicalJson(n) === canonicalJson(o)))));
  const rules = change.rules.filter((o) => !replaced(o));
  return rules.length ? { ...change, rules } : undefined;
}

function without<T extends Asked>(older: T, newer: Asked[]): T | undefined {
  let left = older;
  for (const n of newer) {
    const change = leftOf(left, n);
    if (!change) return undefined;
    left = { ...left, change };
  }
  return left;
}

export const behindNarrower = (record: HelperRecord, user: string, service: string, tool: string) =>
  [...record.wishes, ...(record.flight ? [record.flight] : [])].some(
    (w) => w.narrow && w.change.kind === "rules" && isFor(w, user, service) && w.change.rules.some((r) => r.tool === tool && r.mode === "off"),
  );

export function addWish(record: HelperRecord, wish: Wish): void {
  const left = record.wishes.flatMap((w) => {
    const change = leftOf(w, wish);
    return change ? [{ ...w, change }] : [];
  });
  record.wishes = [...left, wish];
}

export function markGone(record: HelperRecord, user: string, service: string, deviceId?: string): void {
  record.wishes = record.wishes.filter((w) => !isFor(w, user, service));
  const held = record.held.find((h) => h.user === user && h.service === service);
  if (!held) return;
  held.gone = true;
  if (deviceId) held.deviceId = deviceId;
}

export function deriveGone(record: HelperRecord, stands: Stands): void {
  for (const { user, service, wolf } of record.held) if (stands(user, service, wolf) === false) markGone(record, user, service);
  record.wishes = record.wishes.filter((w) => stands(w.user, serviceOf(w.change)!, w.wolf) !== false);
}

export function forgetService(record: HelperRecord, user: string, service: string): void {
  const other = (e: { user: string; change: Change }) => !isFor(e, user, service);
  record.wishes = record.wishes.filter(other);
  record.waiting = record.waiting.filter(other);
  record.unknown = record.unknown.filter(other);
  if (record.flight && !other(record.flight)) delete record.flight;
  record.held = record.held.filter((h) => h.user !== user || h.service !== service);
  notOff(record, user, service);
}

const versionOf = (e: Accepted | Wish) => ("version" in e ? e.version : Infinity);

export const newestKey = (record: HelperRecord, user: string, service: string): Accepted | Wish | undefined =>
  [...record.waiting, ...(record.flight ? [record.flight] : []), ...record.wishes]
    .filter((e) => e.change.kind === "key" && isFor(e, user, service))
    .sort((a, b) => versionOf(b) - versionOf(a))[0];

export function isOlderKey(record: HelperRecord, user: string, change: Change, version = Infinity): boolean {
  if (change.kind !== "key") return false;
  const newest = newestKey(record, user, change.service);
  return newest !== undefined && versionOf(newest) > version;
}

export function hasNewerKey(record: HelperRecord, user: string, service: string): boolean {
  // Marks from an earlier enrolment (below zero) say nothing about what is on the way now.
  const pending = [...record.waiting, ...record.unknown, ...(record.flight ? [record.flight] : [])].filter((e) => e.version >= 0);
  return (
    record.held.some((h) => h.user === user && h.service === service && h.newKey) || pending.some((e) => e.change.kind === "key" && isFor(e, user, service))
  );
}

export function markStatusRead(record: HelperRecord): void {
  for (const held of record.held) {
    delete held.newKey;
    delete held.retryAt;
  }
  // A list refused while narrowing is tried again at once.
  if (record.refusedBlocks?.retryAt !== undefined) delete record.refusedBlocks;
}

export function dropNeverTaken(record: HelperRecord, reported: { version: number; unsent?: true | undefined }, now: number): void {
  const open = (m: Accepted) => (m.version > 0 ? m.version <= reported.version || m.expiresAt > now : reported.unsent === true);
  if (!record.versionBack) record.unknown = record.unknown.filter(open);
}

export function markSeen(record: HelperRecord, one: string): boolean {
  if (record.seen.includes(one)) return false;
  record.seen = [...record.seen, one].slice(-SEEN_MAX);
  return true;
}

// The helper may have taken this: a widening, or a list of blocks, which the next list must cover. Never with the sealed key.
export function markUnknown(record: HelperRecord, entry: Accepted | Flight): void {
  if (entry.change.kind === "approval" || (entry.narrow && entry.change.kind !== "blocks")) return;
  const { sealed: _, ...rest } = entry as Flight;
  record.unknown.push(rest);
}

function stillOpen(mark: Accepted, applied: Accepted): Accepted[] {
  if (mark.changeId === applied.changeId) return [];
  const { change } = applied;
  if (applied.version < mark.version) return [mark];
  if (mark.change.kind === "blocks") return change.kind === "blocks" ? [] : [mark];
  if (!isFor(mark, applied.user, serviceOf(change)!)) return [mark];
  if (change.kind === "disconnect" || (change.kind === "key" && mark.change.kind === "key")) return [];
  if (change.kind !== "rules" || mark.change.kind !== "rules") return [mark];
  const tools = new Set(toolsOf(change));
  const rules = mark.change.rules.filter((r) => !tools.has(r.tool));
  return rules.length ? [{ ...mark, change: { ...mark.change, rules } }] : [];
}

export function fateUnknown(record: HelperRecord, user: string, service: string, blocked: (block: BlockList[number]) => boolean): boolean {
  const known = [...record.blocks, ...(record.wantedBlocks ?? [])];
  return record.unknown.some((m) => {
    const { change } = m;
    if (m.narrow) return false;
    if (change.kind !== "blocks") return isFor(m, user, service);
    return known.some((old) => blocked(old) && !change.blocks.some((b) => covers(b, old)));
  });
}

export const mayAllow = (record: HelperRecord, user: string, service: string, tool: string, definition: string) =>
  record.unknown.some(
    (m) =>
      isFor(m, user, service) && m.change.kind === "rules" && m.change.rules.some((r) => r.tool === tool && r.mode === "allow" && r.definition === definition),
  );

// A widening that was not applied is not sent again: the owner asks again. Blocks are derived, so their refusal is kept.
function notApplied(record: HelperRecord, entry: Accepted | Flight | Wish, result: HelperRefusalCode): Outcome {
  const { user, change, narrow } = entry;
  if (change.kind === "blocks" && !narrow && result !== "superseded") record.refusedBlocks = { list: canonicalJson(change.blocks), code: result };
  return { user, change, result, ...("version" in entry ? { version: entry.version } : {}) };
}

function dropFlight(record: HelperRecord, flight: Flight, refused = false): Outcome[] {
  delete record.flight;
  if (flight.change.kind === "approval") return [];
  if (!refused) markUnknown(record, flight);
  if (!flight.narrow) return [notApplied(record, flight, "expired")];
  const again = flight.change.kind === "rules" ? sendAgain(record, flight) : undefined;
  if (again) record.wishes.unshift({ ...again, changeId: newId() });
  return [];
}

export function dropExpired(record: HelperRecord, now: number): Outcome[] {
  const out: Outcome[] = [];
  if (record.flight && record.flight.expiresAt <= now) out.push(...dropFlight(record, record.flight));
  const old = (w: Wish) => !w.narrow && w.at + LIFETIME <= now;
  for (const w of record.wishes.filter(old)) out.push(notApplied(record, w, "expired"));
  record.wishes = record.wishes.filter((w) => !old(w));
  for (const w of record.waiting.filter((e) => e.expiresAt <= now)) {
    markUnknown(record, w);
    out.push(notApplied(record, w, "expired"));
  }
  record.waiting = record.waiting.filter((e) => e.expiresAt > now);
  return out;
}

export const outstandingTools = (record: HelperRecord, user: string, service: string) =>
  new Set(outstanding(record).flatMap((e) => (isFor(e, user, service) ? toolsOf(e.change) : [])));

export const marksFull = (record: HelperRecord) => record.unknown.length + record.waiting.length >= MARKS_MAX;

export type Waits = (user: string, service: string, wolf?: string) => boolean;

// A disconnect refused earlier goes behind the others, so that it cannot hold them up.
function takeNext(record: HelperRecord, now: number, waits: Waits): Wish | undefined {
  const gone = record.held
    .filter((h) => h.gone && (h.retryAt === undefined || h.retryAt <= now))
    .sort((a, b) => Number(!!a.refused) - Number(!!b.refused) || (a.retryAt ?? 0) - (b.retryAt ?? 0))[0];
  if (gone)
    return {
      changeId: newId(),
      user: gone.user,
      change: { kind: "disconnect", service: gone.service },
      deviceId: gone.deviceId ?? "hub",
      narrow: true,
      at: now,
    };
  const free = (w: Wish) => !record.held.some((h) => h.gone && isFor(w, h.user, h.service));
  const blocks = takeBlocksWish(record, now);
  if (blocks?.narrow) return blocks;
  // Every widening may end up unknown, so none is signed without room for its mark.
  const full = record.versionBack || marksFull(record);
  const due = (w: Wish) => !("service" in w.change && waits(w.user, w.change.service, w.wolf));
  const wish = record.wishes.find((w) => w.narrow && free(w)) ?? record.wishes.find((w) => free(w) && !full && due(w));
  if (!wish) {
    if (!full) return blocks;
    if (blocks) record.blocksStuck = true;
    return undefined;
  }
  record.wishes = record.wishes.filter((w) => w !== wish);
  return wish;
}

function signFlight(record: HelperRecord, key: HelperSigningKey, wish: Wish, now: number): Flight {
  const { user, change, changeId, deviceId } = wish;
  const version = record.version + 1;
  // A widening lives from when it was asked for, however often it is signed.
  const expiresAt = wish.until ?? (wish.narrow ? now : wish.at) + LIFETIME;
  const wolves = [...record.wolves.find((w) => w.user === user)!.wolfIds].sort();
  const { hostId, helperId } = record;
  const statement = canonicalJson(
    StatementSchema.parse({ format: 1, hostId, helperId, user, wolves, version, changeId, deviceId, issuedAt: now, expiresAt, change }),
  );
  const signature = sign(null, Buffer.from(signedText(statement), "utf8"), key.privateKey).toString("base64url");
  return { ...wish, version, expiresAt, statement, signature };
}

function heldKey(record: HelperRecord, user: string, service: string, wolf: string | undefined): Held {
  let held = record.held.find((h) => h.user === user && h.service === service);
  if (!held) record.held.push((held = { user, service }));
  if (wolf) held.wolf = wolf;
  return held;
}

const narrowsNext = (record: HelperRecord, now: number) => takeNext(structuredClone(record), now, () => true)?.narrow === true;

export function signNext(record: HelperRecord, key: HelperSigningKey, now: number, waits: Waits, approval?: Wish): Pick<HelperDeliveryResponse, "changes"> {
  // Don't advance the version: a helper that took the approval answers wrong-version.
  if (record.flight?.change.kind === "approval" && narrowsNext(record, now)) delete record.flight;
  if (!record.flight) {
    const wish = takeNext(record, now, waits) ?? approval;
    if (wish) {
      record.flight = signFlight(record, key, wish, now);
      const { change, user, wolf } = wish;
      if (change.kind === "key") heldKey(record, user, change.service, wolf).newKey = true;
    }
  }
  const f = record.flight;
  const changes = f ? [{ statement: f.statement, signature: f.signature, ...(f.sealed === undefined ? {} : { sealed: f.sealed }) }] : [];
  return { changes };
}

// The helper clears the rules, waiting ones too, of a key that moves to another private origin.
function applyKey(record: HelperRecord, { user, wolf, version }: Accepted | Flight, change: Extract<Change, { kind: "key" }>): void {
  const held = heldKey(record, user, change.service, wolf);
  const origin = change.privateOrigin ?? "";
  if (held.origin !== undefined && held.origin !== origin)
    record.waiting = record.waiting.filter((w) => !(w.version < version && w.change.kind === "rules" && isFor(w, user, change.service)));
  held.origin = origin;
  held.keySha = change.sealedSha256;
  held.newKey = true;
}

function applyAccepted(record: HelperRecord, entry: Accepted | Flight, outcome: "applied" | "waiting"): Outcome {
  const { change, user } = entry;
  const service = serviceOf(change);
  const others = (e: Accepted) => e.changeId !== entry.changeId;
  record.waiting = record.waiting.filter(others);
  // The helper takes one change for a version: any other one signed with this one never arrived.
  if (!record.versionBack) record.unknown = record.unknown.filter((m) => m.changeId === entry.changeId || m.version !== entry.version);
  if (outcome === "waiting") {
    // An older one stays until the helper answers for it: it may have been confirmed before this one arrived.
    const { sealed: _, ...rest } = entry as Flight;
    record.waiting.push(rest);
    return { user, change, result: outcome };
  }
  record.unknown = record.unknown.flatMap((m) => stillOpen(m, entry));
  // Only what this covers: the rest may have been confirmed on the computer, its answer still to come.
  const overtaken = record.waiting.map((w) => ({ w, left: entry.narrow || change.kind === "blocks" ? stillOpen(w, entry) : [w] }));
  const superseded = overtaken.flatMap(({ w, left }) => (left.length ? [] : [w]));
  record.waiting = overtaken.flatMap(({ left }) => left);
  if (change.kind === "key") applyKey(record, entry, change);
  if (change.kind === "blocks") {
    record.blocks = change.blocks;
    if (record.refusedBlocks?.list === canonicalJson(change.blocks)) delete record.refusedBlocks;
  }
  if (change.kind === "disconnect") {
    record.held = record.held.filter((h) => h.user !== user || h.service !== service);
    notOff(record, user, change.service);
  }
  if (change.kind === "rules") notOff(record, user, service!, new Set(toolsOf(change)));
  return { user, change, result: outcome, superseded };
}

// Never past what the helper reports, so that a lying one cannot run the version up.
const raiseVersion = (record: HelperRecord, reported: number) => void (record.version = Math.max(record.version, Math.min(reported, record.version + 1)));

// Sent again only for what no later wish of the owner covers: a newer key, a disconnect, or another rule for the tool.
export function sendAgain(record: HelperRecord, flight: Flight): Wish | undefined {
  const { change, user } = flight;
  const service = serviceOf(change)!;
  if (record.held.some((h) => h.gone && h.user === user && h.service === service)) return undefined;
  return without(flight, record.wishes);
}

function applyRefusal(record: HelperRecord, flight: Flight, code: HelperRefusalCode, reported: number, now: number): Outcome[] {
  const { change, user } = flight;
  if (code === "wrong-version") {
    delete record.flight;
    versionWrong(record, reported);
    if (change.kind !== "key" && change.kind !== "rules") return [];
    const again = sendAgain(record, flight);
    if (!again) return [];
    if (record.versionBack && !flight.narrow) return [{ user, change: again.change, result: code }];
    record.wishes.unshift(again);
    return [];
  }
  if (code === "expired" || code === "change-used") {
    if (code === "change-used") raiseVersion(record, reported);
    return dropFlight(record, flight, code === "expired");
  }
  delete record.flight;
  if (change.kind === "rules" && flight.narrow) {
    const off = change.rules.map((r) => ({ user, service: change.service, tool: r.tool, code }));
    notOff(record, user, change.service, new Set(off.map((r) => r.tool)));
    if (off.length) record.refusedOff = [...(record.refusedOff ?? []), ...off];
  }
  if (change.kind === "disconnect") {
    const held = record.held.find((h) => h.user === user && h.service === change.service);
    if (held) Object.assign(held, { refused: code, retryAt: now + RETRY_AFTER });
  }
  if (change.kind === "blocks" && flight.narrow) record.refusedBlocks = { list: canonicalJson(change.blocks), code, retryAt: now + RETRY_AFTER };
  return [notApplied(record, flight, code)];
}

function versionWrong(record: HelperRecord, reported: number): void {
  if (reported < record.version) {
    record.versionBack = true;
    record.version = reported;
  } else raiseVersion(record, reported);
}

function approvalAnswer(record: HelperRecord, flight: Flight, body: HelperAckBody, now: number): Outcome[] {
  const unsaid = body.outcome === "refused" && NO_ANSWER.includes(body.code);
  if (unsaid && !narrowsNext(record, now)) return [];
  delete record.flight;
  if (body.outcome !== "refused") {
    record.version = flight.version;
    if (!record.versionBack) record.unknown = record.unknown.filter((m) => m.version !== flight.version);
    return [];
  }
  if (body.code === "wrong-version") versionWrong(record, body.version);
  if (body.code === "change-used") {
    raiseVersion(record, body.version);
    return [];
  }
  const { user, change, askId } = flight;
  return [{ user, change, result: body.code, ...(askId ? { askId } : {}) }];
}

export function takeAnswer(record: HelperRecord, body: HelperAckBody, now: number): Outcome[] {
  const { changeId, outcome } = body;
  const flight = record.flight?.changeId === changeId ? record.flight : undefined;
  if (flight?.change.kind === "approval") return approvalAnswer(record, flight, body, now);
  if (body.outcome === "refused" && NO_ANSWER.includes(body.code)) return [];
  if (flight) {
    if (body.outcome === "refused") return applyRefusal(record, flight, body.code, body.version, now);
    record.version = flight.version;
    delete record.flight;
    return [applyAccepted(record, flight, body.outcome)];
  }
  const waiting = record.waiting.find((w) => w.changeId === changeId);
  if (waiting) {
    if (outcome === "waiting") return [];
    if (body.outcome === "applied") return [applyAccepted(record, waiting, "applied")];
    record.waiting = record.waiting.filter((w) => w !== waiting);
    return [notApplied(record, waiting, body.code)];
  }
  const late = record.unknown.find((u) => u.changeId === changeId);
  if (!late) return [];
  if (body.outcome !== "refused") record.version = Math.max(record.version, late.version);
  // The mark stays: the confirmation on the helper may still come, or have come.
  if (body.outcome === "waiting") return [{ user: late.user, change: late.change, result: "waiting" }];
  if (body.outcome === "applied") return [applyAccepted(record, late, "applied")];
  record.unknown = record.unknown.filter((u) => u !== late);
  return [];
}
