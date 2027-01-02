import { unseal } from "@wolfpack/client/runtime";
import { keyFault } from "@wolfpack/gateway";
import { createHash, verify } from "node:crypto";
import type { Config } from "./config.js";
import { keyPrefix } from "./key-header.js";
import { REFUSAL } from "./refusal.js";
import { boundTo, MAX_APPROVALS, MAX_HEARD, MAX_MARKED, settle, type State, statementOf } from "./state.js";
import { canonicalJson, helperKeySealContext, MAX_STATEMENT_BYTES, sameList, signedBytes, type Statement, StatementSchema } from "./statement.js";
import { widens } from "./widen.js";

const MINUTE = 60_000;
const MAX_SEALED = 8192;
const MAX_SIGNATURE = 128;
const SKEW = MINUTE;
const APPROVAL_LIFETIME = 24 * 60 * MINUTE;
const WIDENING_LIFETIME = 24 * 60 * MINUTE;
const NARROWING_LIFETIME = 30 * 24 * 60 * MINUTE;
const MAX_WAITING = 16;
const MAX_WAITING_BYTES = 4 * 1024 * 1024;
const MAX_LOCAL_DISCONNECTS = 64;

export interface SignedChange {
  statement: string;
  signature: string;
  sealed?: string | undefined;
}

export type Signed = { kind: string; version: number; changeId: string; target: string };

export type Verdict = ({ ok: true; state: State; service?: string; waiting?: true; approval?: true; marked?: boolean } | { ok: false; reason: string }) & {
  heard?: State;
};

export type AskOf = (user: string, digest: string) => string | undefined;

export const wolvesOf = (config: Config, user: string): string[] | undefined =>
  config.wolves
    .find((w) => w.user === user)
    ?.wolfIds.slice()
    .sort();

export const sha256Of = (text: string): string => createHash("sha256").update(text).digest("hex");
/** Without the outcome record: what the hub has heard changes nothing an administrator confirms. */
export const stateHashOf = ({ outcomes: _, ...state }: State): string => sha256Of(canonicalJson(state));

function authentic(config: Config, { statement: text, signature, sealed }: SignedChange): Statement | { reason: string } {
  if (Buffer.byteLength(text) > MAX_STATEMENT_BYTES || (sealed?.length ?? 0) > MAX_SEALED || signature.length > MAX_SIGNATURE)
    return { reason: REFUSAL.tooLarge };
  if (!verify(null, signedBytes(text), config.hubKey, Buffer.from(signature, "base64url"))) return { reason: REFUSAL.badSignature };
  try {
    const value: unknown = JSON.parse(text);
    if (canonicalJson(value) !== text) return { reason: REFUSAL.notCanonical };
    return StatementSchema.parse(value);
  } catch {
    return { reason: REFUSAL.badStatement };
  }
}

export function ownStatement(config: Config, signed: SignedChange): Statement | undefined {
  const statement = authentic(config, signed);
  return "reason" in statement || statement.hostId !== config.hostId || statement.helperId !== config.helperId ? undefined : statement;
}

function misaddressed(config: Config, statement: Statement, now: number): string | undefined {
  if (statement.hostId !== config.hostId) return REFUSAL.otherHost;
  if (statement.helperId !== config.helperId) return REFUSAL.otherHelper;
  const wolves = wolvesOf(config, statement.user);
  if (!wolves) return REFUSAL.userNotListed;
  if (!sameList(statement.wolves, wolves)) return REFUSAL.otherWolves;
  return statement.expiresAt <= now ? REFUSAL.expired : undefined;
}

export async function judge(
  config: Config,
  state: State,
  privateKey: Uint8Array,
  signed: SignedChange,
  now: number,
  seen?: (facts: Signed) => void,
  askOf?: AskOf,
): Promise<Verdict> {
  const statement = authentic(config, signed);
  if ("reason" in statement) return { ok: false, reason: statement.reason };
  const { change, version, changeId, user: target } = statement;
  seen?.({ kind: change.kind, version, changeId, target });
  const heard = await hear(config, state, privateKey, statement, signed.sealed);
  const verdict = await decide(config, settle(heard, boundTo(config), now), privateKey, statement, signed, now, askOf);
  return heard === state ? verdict : { ...verdict, heard };
}

async function openKey(
  config: Config,
  privateKey: Uint8Array,
  { change, changeId, user }: Statement,
  sealed: string | undefined,
): Promise<{ key?: string; issuedAt?: number } | { reason: string }> {
  if ((change.kind === "key") !== (sealed !== undefined)) return { reason: REFUSAL.keyDoesNotFit };
  if (change.kind !== "key" || sealed === undefined) return {};
  if (sha256Of(sealed) !== change.sealedSha256) return { reason: REFUSAL.keyDoesNotMatch };
  try {
    const { key, issuedAt } = await unseal(privateKey, sealed, helperKeySealContext({ ...change, hostId: config.hostId, user, changeId }));
    if (key) return { key: keyPrefix(change.header) ? key.replace(/^\s*Bearer(?:\s+|$)/i, "") : key, issuedAt };
  } catch {
    // Refused below; the error is dropped, it may quote what was sealed.
  }
  return { reason: REFUSAL.keyUnopened };
}

async function keyFor(config: Config, privateKey: Uint8Array, statement: Statement, sealed: string | undefined, now: number) {
  const opened = await openKey(config, privateKey, statement, sealed);
  if ("issuedAt" in opened && now - opened.issuedAt! > WIDENING_LIFETIME + SKEW) return { reason: REFUSAL.expired };
  return opened;
}

type Service = State["users"][number]["services"][number];
type KeyChange = Extract<Statement["change"], { kind: "key" }>;

const keyHashOf = (key: string) => sha256Of(key.trim().replace(/^Bearer\s+/i, ""));
const listedHash = (state: State, hash: string) => (state.marked?.includes(hash) ?? false) || (state.heard?.includes(hash) ?? false);

export const readsMarked = (state: State, entry: Service): boolean => listedHash(state, keyHashOf(entry.connection.key));

const storedService = (state: State, user: string, service: string) => state.users.find((u) => u.user === user)?.services.find((s) => s.service === service);

export function waitingMarked(state: State, { user, change }: { user: string; change: KeyChange }, keyHash: string | undefined): boolean {
  if (change.movedFromWolf || (keyHash !== undefined && listedHash(state, keyHash))) return true;
  const entry = storedService(state, user, change.service);
  return entry !== undefined && readsMarked(state, entry);
}

async function hear(config: Config, state: State, privateKey: Uint8Array, statement: Statement, sealed: string | undefined): Promise<State> {
  const { change, hostId, helperId } = statement;
  if (hostId !== config.hostId || helperId !== config.helperId || change.kind !== "key" || !change.movedFromWolf) return state;
  const opened = await openKey(config, privateKey, statement, sealed);
  if ("reason" in opened || !opened.key) return state;
  const hash = keyHashOf(opened.key!);
  const marked = state.marked ?? [];
  if (marked.includes(hash)) return state;
  const stored = state.users.some((u) => u.services.some((s) => keyHashOf(s.connection.key) === hash));
  if (stored && marked.length < MAX_MARKED) return { ...state, marked: [...marked, hash] };
  const heard = state.heard ?? [];
  if (heard.at(-1) === hash) return state;
  return { ...state, heard: [...heard.filter((h) => h !== hash), hash].slice(-MAX_HEARD) };
}

/** The state with the change in effect, or why it cannot be. Version and used IDs are the caller's. */
function applyChange(state: State, statement: Statement, key?: string): State | string {
  const { user, wolves, change } = statement;
  if (change.kind === "approval") return REFUSAL.unsupported;
  const next = structuredClone(state);
  let owner = next.users.find((u) => u.user === user);
  if (!owner) next.users.push((owner = { user, wolves, services: [] }));
  else if (!sameList(owner.wolves, wolves)) Object.assign(owner, { wolves, services: [] });
  if (change.kind === "blocks") {
    next.blocks = change.blocks;
    return next;
  }
  const { service } = change;
  const entry = owner.services.find((s) => s.service === service);
  if (change.kind === "disconnect") {
    owner.services = owner.services.filter((s) => s !== entry);
    return next;
  }
  if (change.kind === "rules") {
    if (!entry) return REFUSAL.notConnected;
    const listed = new Set(entry.rules.map((r) => r.tool));
    for (const rule of change.rules) {
      entry.rules = entry.rules.filter((r) => r.tool !== rule.tool);
      if (rule.mode !== "off" || listed.has(rule.tool)) entry.rules.push(rule);
    }
    return next;
  }
  if (key === undefined) return REFUSAL.keyUnopened;
  if (!key || keyFault(change.header, keyPrefix(change.header), key)) return REFUSAL.unusableKey;
  const { serviceKind: kind, address, header, privateOrigin, sealedSha256 } = change;
  const connection = { kind, key, address, header, sealedSha256, ...(privateOrigin === undefined ? {} : { privateOrigin }) };
  if (!entry) owner.services.push({ service, connection, rules: [] });
  else {
    const before = entry.connection;
    const moved = before.kind !== kind || before.address !== address || before.header !== header || before.privateOrigin !== privateOrigin;
    if (moved) {
      entry.rules = [];
      next.waiting = next.waiting.filter((w) => {
        const old = statementOf(w);
        return !(old.user === user && old.change.kind === "rules" && old.change.service === service);
      });
    }
    entry.connection = connection;
  }
  return next;
}

function replaces({ user, change }: Statement, old: Statement): boolean {
  if (change.kind === "blocks") return old.change.kind === "blocks";
  if (old.user !== user) return false;
  if (change.kind === "key") return old.change.kind === "key" && old.change.service === change.service;
  if (change.kind !== "rules" || old.change.kind !== "rules" || old.change.service !== change.service) return false;
  const tools = new Set(change.rules.map((r) => r.tool));
  return old.change.rules.some((r) => tools.has(r.tool));
}

/** Whether a change applied at once drops a waiting one, so that confirming it cannot undo the narrowing. */
function overtakes({ user, change }: Pick<Statement, "user" | "change">, old: Statement): boolean {
  if (change.kind === "blocks") return old.change.kind === "blocks";
  return old.user === user && "service" in change && "service" in old.change && old.change.service === change.service;
}

export function servicesInEffect(config: Config, state: State, user: string): State["users"][number]["services"] {
  const stored = state.users.find((u) => u.user === user);
  return stored && sameList(stored.wolves, wolvesOf(config, user) ?? []) ? stored.services : [];
}

interface Confirmation {
  changeId: string;
  sha256: string;
  stateHash: string;
  inWolfFiles?: boolean | undefined;
}

export async function approve(
  config: Config,
  fresh: Config | undefined,
  state: State,
  privateKey: Uint8Array,
  { changeId, sha256, stateHash, inWolfFiles }: Confirmation,
  now: number,
): Promise<Verdict> {
  const refuse = (reason: string): Verdict => ({ ok: false, reason });
  const entry = state.waiting.find((w) => statementOf(w).changeId === changeId);
  if (!entry) return refuse(REFUSAL.noSuchChange);
  const statement = authentic(config, entry);
  if ("reason" in statement) return refuse(statement.reason);
  const bound = boundTo(config);
  if (!fresh || boundTo(fresh) !== bound) return refuse(REFUSAL.settingsChanged);
  const wrong = misaddressed(fresh, statement, now);
  if (wrong !== undefined) return refuse(wrong);
  if (state.boundTo !== bound) return refuse(REFUSAL.otherSettings);
  if (sha256Of(entry.statement) !== sha256) return refuse(REFUSAL.otherStatement);
  if (stateHashOf(state) !== stateHash) return refuse(REFUSAL.stateChanged);
  const opened = await keyFor(config, privateKey, statement, entry.sealed, now);
  if ("reason" in opened) return refuse(opened.reason);
  const settled = settle(state, bound, now);
  const hash = opened.key === undefined ? undefined : keyHashOf(opened.key);
  const { user, change } = statement;
  const marked = change.kind === "key" ? inWolfFiles === true || waitingMarked(settled, { user, change }, hash) : undefined;
  if (marked === false && inWolfFiles === undefined) return refuse(REFUSAL.noAnswer);
  let applied = applyChange(settled, statement, opened.key);
  if (typeof applied === "string") return refuse(applied);
  if (marked && !applied.marked?.includes(hash!)) {
    if ((applied.marked?.length ?? 0) >= MAX_MARKED) return refuse(REFUSAL.tooManyMarked);
    applied = { ...applied, marked: [...(applied.marked ?? []), hash!] };
  }
  const waiting = applied.waiting.filter((w) => statementOf(w).changeId !== changeId);
  const about = "service" in change ? { service: change.service } : {};
  return { ok: true, state: { ...applied, waiting }, ...about, ...(marked === undefined ? {} : { marked }) };
}

export function sameKey(state: State, user: string, entry: Service) {
  const hash = keyHashOf(entry.connection.key);
  const connected = state.users.flatMap((u) =>
    u.services
      .filter((s) => (u.user !== user || s.service !== entry.service) && keyHashOf(s.connection.key) === hash)
      .map((s) => ({ user: u.user, service: s.service })),
  );
  const waiting = state.waiting.flatMap((w) => {
    const { user, changeId, change } = statementOf(w);
    if (w.keyHash !== hash || change.kind !== "key") return [];
    return [{ user, service: change.service, changeId, ...(change.movedFromWolf ? { moved: true } : {}) }];
  });
  return [...connected, ...waiting];
}

export function declareReplaced(config: Config, state: State, { user, service, stateHash }: { user: string; service: string; stateHash: string }): Verdict {
  if (stateHashOf(state) !== stateHash) return { ok: false, reason: REFUSAL.stateChanged };
  const entry = servicesInEffect(config, state, user).find((s) => s.service === service);
  if (!entry) return { ok: false, reason: REFUSAL.notConnected };
  if (!readsMarked(state, entry)) return { ok: false, reason: REFUSAL.notMarked };
  const hash = keyHashOf(entry.connection.key);
  const without = (hashes: string[] = []) => hashes.filter((h) => h !== hash);
  return { ok: true, state: { ...state, marked: without(state.marked), heard: without(state.heard) }, service };
}

export function disconnectLocally(state: State, user: string, service: string, now: number): State | undefined {
  const waiting = state.waiting.filter((w) => !overtakes({ user, change: { kind: "disconnect", service } }, statementOf(w)));
  const connected = state.users.some((u) => u.user === user && u.services.some((s) => s.service === service));
  if (!connected && waiting.length === state.waiting.length) return undefined;
  const users = state.users.map((u) => (u.user === user ? { ...u, services: u.services.filter((s) => s.service !== service) } : u));
  const earlier = state.localDisconnects.filter((d) => d.user !== user || d.service !== service);
  return { ...state, users, waiting, localDisconnects: [...earlier, { user, service, at: now }].slice(-MAX_LOCAL_DISCONNECTS) };
}

function takeApproval(state: State, statement: Statement, signed: SignedChange, id: string, now: number): Verdict {
  const held = (state.approvals ?? []).filter((a) => a.id !== id && statementOf(a).expiresAt > now);
  if (held.length >= MAX_APPROVALS) return { ok: false, reason: REFUSAL.tooManyWaiting };
  const approvals = [...held, { id, statement: signed.statement, signature: signed.signature }];
  return { ok: true, approval: true, state: { ...state, approvals, version: statement.version, used: [...state.used, statement.changeId] } };
}

async function decide(
  config: Config,
  state: State,
  privateKey: Uint8Array,
  statement: Statement,
  signed: SignedChange,
  now: number,
  askOf?: AskOf,
): Promise<Verdict> {
  const { sealed } = signed;
  const refuse = (reason: string): Verdict => ({ ok: false, reason });
  const { change, issuedAt, expiresAt, user } = statement;
  const wrong = misaddressed(config, statement, now);
  if (wrong !== undefined) return refuse(wrong);
  if (issuedAt > now + SKEW) return refuse(REFUSAL.futureIssue);
  const widening = widens(servicesInEffect(config, state, user), state.blocks, change);
  const lifetime = change.kind === "approval" ? APPROVAL_LIFETIME : widening ? WIDENING_LIFETIME : NARROWING_LIFETIME;
  if (expiresAt - issuedAt > lifetime) return refuse(REFUSAL.longLifetime);
  if (state.used.includes(statement.changeId)) return refuse(REFUSAL.changeUsed);
  if (statement.version !== state.version + 1) return refuse(REFUSAL.wrongVersion);
  if (change.kind === "approval") {
    if (sealed !== undefined) return refuse(REFUSAL.keyDoesNotFit);
    const id = askOf?.(user, change.digest);
    return id === undefined ? refuse(REFUSAL.noSuchAsk) : takeApproval(state, statement, signed, id, now);
  }
  const opened = await keyFor(config, privateKey, statement, sealed, now);
  if ("reason" in opened) return refuse(opened.reason);
  const applied = applyChange(state, statement, opened.key);
  if (typeof applied === "string") return refuse(applied);

  const spent = { version: statement.version, used: [...state.used, statement.changeId] };
  const about = "service" in change ? { service: change.service } : {};
  if (!widening) {
    const waiting = applied.waiting.filter((w) => !overtakes(statement, statementOf(w)));
    return { ok: true, state: { ...applied, ...spent, waiting }, ...about };
  }
  const entry = {
    statement: signed.statement,
    signature: signed.signature,
    ...(sealed === undefined ? {} : { sealed }),
    ...(opened.key === undefined ? {} : { keyHash: keyHashOf(opened.key) }),
  };
  const waiting = [...state.waiting.filter((w) => !replaces(statement, statementOf(w))), entry];
  if (waiting.length > MAX_WAITING || Buffer.byteLength(JSON.stringify(waiting)) > MAX_WAITING_BYTES) return refuse(REFUSAL.tooManyWaiting);
  return { ok: true, state: { ...state, ...spent, waiting }, waiting: true, ...about };
}
