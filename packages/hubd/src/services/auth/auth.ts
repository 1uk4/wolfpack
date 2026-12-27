/**
 * Device-token store. `<dataDir>/auth/tokens.json` holds ONLY sha256 hashes of tokens and pairing codes (mode 0600, atomic rename).
 *
 * Writers: every mutation of tokens.json (pair, redeem, revoke; the CLI and the running hubd) runs under a cross-process exclusive
 * lock (`tokens.json.lock`, O_EXCL, stale after 10s) and RE-READS the file inside it, so concurrent writers cannot lose updates.
 * `lastUsedAt` is NOT in tokens.json: it lives in `last-used.json`, written only by the running hubd (debounced), so a use
 * recorded by the hub can never resurrect a revoked token. Readers (`verify`) cache the parsed file by its stat stamp, so a
 * change by the CLI is seen on the next request. The server also watches the stamp to close SSE streams of revoked tokens.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { dirname, join } from "node:path";
import { parseTokenScope, type Actor, type ParsedTokenScope, type TokenKind } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { tokensFile } from "../../ports/layout.js";
import { createSecretFilesPort, type SecretFilesPort } from "../../ports/secret-files.js";

const DEFAULT_FILES = createSecretFilesPort();
import { loadOrCreateSigningKey, publicHalf, readSigningKey } from "../../adapters/signing-key.js";
import { SIGNED_TOKEN_TTL_MS, looksSigned, scopeOfKind, signToken } from "./signed-token.js";
import { verifySignedToken } from "@wolfpack/client/node";

/** Who a request is (always a verified device token). */
export interface AuthIdentity {
  tokenId?: string;
  kind?: TokenKind;
  hostId?: string;
  owner: string;
  /** What the token may do (owner, device, wolf:<name>@<machine>, machine:<id>). Derived from the record: see parsedScopeOf. */
  scope: ParsedTokenScope;
  /** The token record names its scope itself (wolf:<name>@<machine>, machine:<id>, owner, device); false for legacy tokens whose scope is derived from kind and host. */
  explicitScope?: boolean;
  /** True for a short-lived device token an owner upgraded for gate actions (see requireGate). */
  gate?: boolean;
}

export const PAIRING_TTL_MS = 10 * 60 * 1000;
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 2_000; // default for the CLI; hubd passes 0
const LAST_USED_FLUSH_MS = 5_000;
const RACY_MS = 2_000;
/** The single owner identity for now (console/browser tokens act as this operator). */
export const OWNER = "owner";

export interface TokenRecord {
  id: string;
  hash: string;
  label: string;
  kind: TokenKind;
  /** The host a worker token belongs to (required for kind worker). */
  hostId?: string;
  owner: string;
  createdAt: string;
  /** Id of the device token whose pairing-code mint produced this token (absent: minted on the host CLI, or predates provenance). */
  mintedBy?: string;
  /** The hub owner: may revoke any non-worker device (server.ts ownerCaller). Set only on the host CLI (`hubd pair --owner`, `hubd tokens owner`), never over HTTP and never inherited through a pairing code. Absent on older records. */
  isOwner?: boolean;
  /** Explicit scope (wolf:<name>@<machine> or machine:<id>, or owner / device when issued through POST /v1/tokens). Absent on legacy tokens: scopeOfRecord derives it. */
  scope?: string;
}
/** A token as shown by `tokens list` (no hash); lastUsedAt merged from last-used.json. */
export type TokenView = Omit<TokenRecord, "hash"> & { lastUsedAt: string | null };
interface PairingRecord {
  hash: string;
  /** What this code may become: fixed when the code is minted (`hubd pair --kind ... --host-id ...`). */
  kind?: TokenKind;
  hostId?: string;
  /** Operator-chosen device label (`hubd pair --label`); wins over the label the redeeming browser sends. */
  label?: string;
  /** Id of the device token that minted this code (POST /v1/tokens/pairing-codes); absent for `hubd pair`. */
  mintedBy?: string;
  /** `hubd pair --owner`: the redeemed token is an owner. */
  isOwner?: boolean;
  /** `hubd pair --signed`: redeeming also returns a hub-signed token (opt-in; absent = opaque token only). */
  signed?: boolean;
  /** The scope the redeemed token gets (fixed when the code is minted). Redeem re-checks it against the pack. */
  scope?: string;
  createdAt: string;
  expiresAt: string;
}
interface StoreFile {
  tokens: TokenRecord[];
  pairings: PairingRecord[];
}

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const eq = (a: string, b: string) => {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
};
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Read + parse. Missing = empty. Corrupt = throws (a writer must never overwrite a file it could not read). */
function load(file: string, files: SecretFilesPort): StoreFile {
  let raw: string;
  try {
    raw = files.read(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { tokens: [], pairings: [] };
    throw e;
  }
  const j = JSON.parse(raw) as Partial<StoreFile>;
  return { tokens: Array.isArray(j.tokens) ? j.tokens : [], pairings: Array.isArray(j.pairings) ? j.pairings : [] };
}
const save = (files: SecretFilesPort, file: string, s: StoreFile) => files.writeAtomic(file, JSON.stringify(s, null, 2) + "\n");

/** Lock options. `waitMs` 0 = fail fast with `busy` (the hub, so it never stalls its event loop); the CLI waits a little. */
export interface LockOptions {
  waitMs?: number;
  staleMs?: number;
}

/**
 * Break a stale lock without ever letting two waiters both win: rename it to a name unique to this caller (atomic; exactly one
 * waiter's rename succeeds, the rest get ENOENT), then check what we moved really was stale. If a live lock slipped in between our
 * stat and our rename, put it back (link fails if yet another took the path). Returns true when WE removed a stale lock.
 */
export function tryBreakStaleLock(lock: string, staleMs: number, files: SecretFilesPort = DEFAULT_FILES): boolean {
  // Known best-effort window: stat -> rename is not atomic; a live lock refreshed in between is detected and restored below, not prevented.
  try {
    if (Date.now() - files.mtimeMs(lock) <= staleMs) return false;
  } catch {
    return false; // gone meanwhile
  }
  const moved = `${lock}.${randomBytes(8).toString("hex")}`;
  try {
    files.rename(lock, moved);
  } catch {
    return false; // another waiter won the break
  }
  try {
    if (Date.now() - files.mtimeMs(moved) <= staleMs) {
      try {
        files.link(moved, lock); // we grabbed a live lock: restore it
      } catch {
        /* someone else already took the path */
      }
      return false;
    }
    return true;
  } finally {
    try {
      files.unlink(moved);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Cross-process exclusive lock: `<file>.lock` created O_EXCL holding a random nonce. A lock older than `staleMs` (holder died) is
 * broken via tryBreakStaleLock. Release removes the lock only while it still holds OUR nonce.
 */
function withLock<T>(file: string, fn: () => T, o: LockOptions = {}, files: SecretFilesPort = DEFAULT_FILES): T {
  const lock = `${file}.lock`;
  const waitMs = o.waitMs ?? LOCK_WAIT_MS;
  const staleMs = o.staleMs ?? LOCK_STALE_MS;
  files.ensureDir(dirname(file));
  const nonce = randomBytes(12).toString("hex");
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      files.createLock(lock, nonce);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (tryBreakStaleLock(lock, staleMs, files)) continue;
    if (Date.now() >= deadline) throw new HubError("busy", "token store is locked by another process; retry");
    sleepSync(Math.min(10 + Math.floor(Math.random() * 20), Math.max(1, deadline - Date.now())));
  }
  try {
    return fn();
  } finally {
    try {
      files.releaseLock(lock, nonce);
    } catch {
      /* already broken as stale */
    }
  }
}

/**
 * The actor a token acts as: console/browser = the owner as operator; worker = its hostId as a `wolf` actor.
 * A worker token is attributed to its HOST; hubd lets it act for any active wolf the registry places on that host (server.ts wolfActorFor). The hub stamps by / tokenId / hostId on every ledger event it writes.
 */
export function actorOf(t: Pick<TokenRecord, "kind" | "hostId" | "owner">): Actor {
  return t.kind === "worker" ? { id: t.hostId ?? "unknown-host", kind: "wolf" } : { id: t.owner, kind: "operator" };
}

/** The scope string of a record: its explicit scope ("owner" only with the owner flag), else a legacy worker token is machine:<hostId>, an owner-flagged token owner, anything else device. */
export function scopeOfRecord(t: Pick<TokenRecord, "kind" | "hostId" | "scope" | "isOwner">): string {
  if (t.scope === "owner" && !t.isOwner) return "device"; // the owner flag was cleared: the stored scope no longer counts
  if (t.scope) return t.scope;
  if (t.kind === "worker") return `machine:${t.hostId ?? "unknown-host"}`;
  return t.isOwner ? "owner" : "device"; // matches ownerCaller: only the owner FLAG makes an owner
}
/** Parsed scope of a record (a legacy worker token with an odd host id still reads as a machine scope). */
export function parsedScopeOf(t: Pick<TokenRecord, "kind" | "hostId" | "scope" | "isOwner">): ParsedTokenScope {
  const p = parseTokenScope(scopeOfRecord(t));
  if (p) return p;
  return t.kind === "worker" ? { kind: "machine", machine: t.hostId ?? "unknown-host" } : { kind: t.isOwner ? "owner" : "device" };
}
/** The token kind, host and owner flag a scope is stored as. owner = a console token with the owner flag; device = a browser token; wolf and machine = a worker token of the machine. */
function bindOfScope(scope: string): { kind: TokenKind; hostId?: string; isOwner?: boolean } {
  const p = parseTokenScope(scope);
  if (!p) throw new HubError("invalid_request", "scope must be owner, device, wolf:<name>@<machine> or machine:<id>");
  if (p.kind === "owner") return { kind: "console", isOwner: true };
  if (p.kind === "device") return { kind: "browser" };
  if (!HOST_ID.test(p.machine)) throw new HubError("invalid_request", "a machine id in a scope must be lower-case letters, digits and hyphens");
  return { kind: "worker", hostId: p.machine };
}
/** Lifetime of a gate-marked token. */
const GATE_TTL_MS = 5 * 60 * 1000;

const HOST_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function createTokenStore(
  dataDir: string,
  now: () => number = Date.now,
  lockOpts: LockOptions = {},
  packId = "default",
  files: SecretFilesPort = DEFAULT_FILES,
) {
  let scopeCheck: (scope: string) => void = () => {};
  const issuer = packId || "default"; // the `iss` of every signed token; an empty one would fail the claims schema
  const file = tokensFile(dataDir);
  const lastUsedFile = join(dirname(file), "last-used.json");
  const mutate = <T>(fn: (s: StoreFile) => T): T =>
    withLock(
      file,
      () => {
        const s = load(file, files); // fresh, inside the lock
        const before = JSON.stringify(s);
        try {
          return fn(s);
        } finally {
          if (JSON.stringify(s) !== before) save(files, file, s); // also persists a prune when the op then throws
        }
      },
      lockOpts,
      files,
    );

  // verify(): parsed file cached by stamp.
  let cache: { stamp: string; tokens: TokenRecord[]; ok: boolean } | undefined;
  let warnedStamp = "";
  /** mtime/ctime in ns + size + inode (bigint), so a replaced file is not mistaken for the cached one. */
  const statStamp = (): { stamp: string; ageMs: number } => {
    try {
      const st = files.stat(file);
      return { stamp: `${st.mtimeNs}:${st.ctimeNs}:${st.size}:${st.ino}`, ageMs: Date.now() - st.mtimeMs };
    } catch {
      return { stamp: "none", ageMs: Infinity };
    }
  };
  const stamp = (): string => statStamp().stamp;
  /** `ok: false` = the file exists but is unreadable/corrupt (tokens read as none). */
  const readTokensState = (): { tokens: TokenRecord[]; ok: boolean } => {
    const { stamp: st, ageMs } = statStamp();
    if (cache?.stamp === st) return { tokens: cache.tokens, ok: cache.ok };
    let result: { tokens: TokenRecord[]; ok: boolean };
    try {
      result = { tokens: load(file, files).tokens, ok: true };
    } catch (e) {
      if (warnedStamp !== st) {
        warnedStamp = st;
        console.error(`hubd: ${file} is unreadable (${e instanceof Error ? e.message : String(e)}); all tokens are refused until it is fixed`);
      }
      result = { tokens: [], ok: false };
    }
    // Racy-git rule: a file modified within RACY_MS may change again without moving the stamp, so do not trust a cache of it.
    cache = ageMs >= RACY_MS ? { stamp: st, ...result } : undefined;
    return result;
  };
  const readTokens = (): TokenRecord[] => readTokensState().tokens;

  // lastUsedAt: in memory, flushed (debounced) to last-used.json by the running hub only.
  const lastUsed = new Map<string, string>();
  let dirty = false;
  let timer: NodeJS.Timeout | undefined;
  const readLastUsed = (): Record<string, string> => {
    try {
      return JSON.parse(files.read(lastUsedFile)) as Record<string, string>;
    } catch {
      return {};
    }
  };
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!dirty) return;
    try {
      const state = readTokensState();
      if (!state.ok) return; // tokens.json unreadable: do not wipe last-used.json; keep the data in memory and retry on the next touch
      dirty = false;
      const live = new Set(state.tokens.map((t) => t.id));
      const out: Record<string, string> = {};
      for (const [id, at] of Object.entries({ ...readLastUsed(), ...Object.fromEntries(lastUsed) })) if (live.has(id)) out[id] = at;
      files.writeAtomic(lastUsedFile, JSON.stringify(out) + "\n");
    } catch (e) {
      console.error("hubd: could not write last-used.json:", e);
    }
  };

  let key: ReturnType<typeof loadOrCreateSigningKey> | undefined;
  /** Creates the key: only redeem (signed code) and publicKey() call this. */
  const hubKey = () => (key ??= loadOrCreateSigningKey(dataDir, files));
  /** Never creates: the verify path. Undefined while no valid key file exists (not cached, so a later creation is seen). */
  const peekKey = () => (key ??= readSigningKey(dataDir, files));
  const verifyOpaque = (token: string): TokenRecord | undefined => {
    const h = sha256(token);
    let found: TokenRecord | undefined;
    for (const t of readTokens()) if (eq(t.hash, h) && !found) found = t;
    return found;
  };

  /** Resolve a bearer token (cached by file stamp, so a revoke is seen on the next request). Corrupt file = undefined (401). A signed token is bound to its device record (`sub`), so revoking the record kills it. */
  const verifyFull = (token: string): { rec: TokenRecord; gate?: boolean } | undefined => {
    if (!looksSigned(token)) {
      const rec = verifyOpaque(token);
      return rec ? { rec } : undefined;
    }
    try {
      const k = peekKey();
      if (!k) return undefined; // no key yet: no signed token can be ours; never create one here
      const r = verifySignedToken({ iss: issuer, kid: publicHalf(k).kid, publicKey: publicHalf(k).publicKeyPem }, token, now());
      if (!r.ok) return undefined;
      const rec = readTokens().find((t) => t.id === r.claims.sub);
      return rec ? { rec, ...(r.claims.gate ? { gate: true } : {}) } : undefined;
    } catch {
      return undefined; // an unreadable key or token file is a 401, not a 500
    }
  };

  return {
    file,
    lastUsedFile,
    /** The public half of the hub signing key (what a machine caches to verify signed tokens offline). Creates the key on first use. */
    publicKey: () => publicHalf(hubKey()),
    /** @internal TEST-ONLY: run `fn` under the store lock. */
    withLockForTest<T>(fn: () => T): T {
      return withLock(file, fn, lockOpts, files);
    },
    /** Mint a single-use pairing code (valid PAIRING_TTL_MS). Expired codes are pruned. */
    mintPairingCode(given: { kind?: TokenKind; hostId?: string; label?: string; mintedBy?: string; isOwner?: boolean; signed?: boolean; scope?: string }): {
      code: string;
      expiresAt: string;
    } {
      if (given.scope !== undefined) scopeCheck(given.scope); // a wolf or machine scope must match the pack
      const derived = given.scope !== undefined ? bindOfScope(given.scope) : undefined;
      if (derived && ((given.kind !== undefined && given.kind !== derived.kind) || (given.hostId !== undefined && given.hostId !== derived.hostId)))
        throw new HubError("invalid_request", "kind or host does not match the scope");
      const bind = { ...given, ...(derived ?? {}), kind: (derived?.kind ?? given.kind) as TokenKind, ...(derived ? { signed: true } : {}) };
      if (!bind.kind) throw new HubError("invalid_request", "a pairing code needs a kind or a scope");
      if (bind.kind === "worker" && !bind.hostId) throw new HubError("invalid_request", "a worker pairing code needs a hostId");
      if (bind.kind !== "worker" && bind.hostId) throw new HubError("invalid_request", "only a worker pairing code takes a hostId");
      if (bind.hostId && !HOST_ID.test(bind.hostId)) throw new HubError("invalid_request", "hostId must be lower-case letters, digits and hyphens");
      const label = bind.label?.trim().slice(0, 64) || undefined;
      const code = randomBytes(12).toString("base64url");
      const expiresAt = new Date(now() + PAIRING_TTL_MS).toISOString();
      mutate((s) => {
        s.pairings = s.pairings.filter((p) => Date.parse(p.expiresAt) > now());
        s.pairings.push({
          hash: sha256(code),
          kind: bind.kind,
          ...(bind.hostId ? { hostId: bind.hostId } : {}),
          ...(label ? { label } : {}),
          ...(bind.mintedBy ? { mintedBy: bind.mintedBy } : {}),
          ...(bind.isOwner && bind.kind !== "worker" ? { isOwner: true } : {}),
          ...(bind.signed ? { signed: true } : {}),
          ...(given.scope !== undefined ? { scope: given.scope } : {}),
          createdAt: new Date(now()).toISOString(),
          expiresAt,
        });
      });
      return { code, expiresAt };
    },
    /**
     * Exchange a code for a token (atomic under the lock: a code redeems at most once). The token's kind and hostId come from the
     * CODE; `kind` / `hostId` in the request are optional and must match it. 401 for unknown/used/expired/mismatched (a mismatch
     * does not consume the code).
     */
    redeem(
      code: string,
      label: string,
      kind?: TokenKind,
      hostId?: string,
    ): { token: string; tokenId: string; kind: TokenKind; label: string; hostId?: string; signedToken?: string; scope?: string; kid?: string } {
      const token = randomBytes(32).toString("base64url");
      const tokenId = `tok-${randomBytes(5).toString("hex")}`;
      const h = sha256(code);
      // Load or create the signing key BEFORE the mutation when this code is signed: a key failure must not 500 mid-mutate or consume the code.
      if (load(file, files).pairings.some((p) => p.signed && eq(p.hash, h))) hubKey();
      return mutate((s) => {
        const live = s.pairings.filter((p) => Date.parse(p.expiresAt) > now());
        const hit = live.find((p) => eq(p.hash, h));
        s.pairings = live; // a prune changes the file; a miss without a prune does not
        if (!hit || !hit.kind) throw new HubError("unauthenticated", "unknown, used or expired pairing code");
        if ((kind !== undefined && kind !== hit.kind) || (hostId !== undefined && hostId !== hit.hostId))
          throw new HubError("unauthenticated", "this pairing code was issued for a different kind or host");
        if (hit.scope !== undefined) {
          try {
            scopeCheck(hit.scope); // the wolf may have been retired, or the machine removed, since the code was minted
          } catch (e) {
            throw new HubError("unauthenticated", e instanceof Error ? e.message : "this pairing code's scope is no longer valid");
          }
        }
        s.pairings = live.filter((p) => p !== hit);
        s.tokens.push({
          id: tokenId,
          hash: sha256(token),
          label: hit.label ?? label,
          kind: hit.kind,
          ...(hit.hostId ? { hostId: hit.hostId } : {}),
          owner: OWNER,
          createdAt: new Date(now()).toISOString(),
          ...(hit.mintedBy ? { mintedBy: hit.mintedBy } : {}),
          ...(hit.isOwner ? { isOwner: true } : {}),
          ...(hit.scope !== undefined ? { scope: hit.scope } : {}),
        });
        return {
          token,
          tokenId,
          kind: hit.kind,
          label: hit.label ?? label,
          ...(hit.hostId ? { hostId: hit.hostId } : {}),
          ...(hit.scope !== undefined ? { scope: hit.scope, kid: hubKey().kid } : {}),
          // opt-in: a 72h hub-signed token for the same device, alongside the opaque one
          ...(hit.signed
            ? {
                signedToken: signToken(hubKey(), {
                  iss: issuer,
                  sub: tokenId,
                  scope: hit.scope ?? scopeOfKind(hit.kind, hit.hostId),
                  jti: randomBytes(8).toString("hex"),
                  now: now(),
                }).token,
              }
            : {}),
        };
      });
    },
    /** Resolve a bearer token (cached by file stamp, so a revoke is seen on the next request). Corrupt file = undefined (401). */
    verify(token: string): TokenRecord | undefined {
      return verifyFull(token)?.rec;
    },
    /** Like verify, plus the gate marker of a signed token (an opaque token never has one). */
    verifyFull,
    /** Install the pack check for wolf and machine scopes (throws invalid_request when the wolf or machine does not fit the pack). Called by the hub. */
    setScopeCheck(fn: (scope: string) => void): void {
      scopeCheck = fn;
    },
    /** Issue a token for `scope` directly (mint a code and redeem it in one step). Returns the opaque token and the signed one. */
    issue(
      scope: string,
      label: string,
      mintedBy?: string,
    ): { token: string; tokenId: string; scope: string; signedToken: string; kid: string; publicKey: string; expiresAt: string } {
      const { code } = this.mintPairingCode({ scope, label, ...(mintedBy ? { mintedBy } : {}) });
      const r = this.redeem(code, label);
      const k = hubKey();
      return {
        token: r.token,
        tokenId: r.tokenId,
        scope,
        signedToken: r.signedToken!,
        kid: k.kid,
        publicKey: k.publicKeyPem,
        expiresAt: new Date(now() + SIGNED_TOKEN_TTL_MS).toISOString(),
      };
    },
    /** A 5-minute device token carrying the gate marker, for the device token `id`. Only a device-scoped token can be upgraded. */
    issueGate(id: string): { signedToken: string; expiresAt: string } {
      const rec = readTokens().find((t) => t.id === id);
      if (!rec) throw new HubError("not_found", `no token ${id}`);
      if (scopeOfRecord(rec) !== "device") throw new HubError("invalid_request", "only a device token can be upgraded for gate actions");
      const { token } = signToken(hubKey(), {
        iss: issuer,
        sub: id,
        scope: "device",
        jti: randomBytes(8).toString("hex"),
        gate: true,
        now: now(),
        ttlMs: GATE_TTL_MS,
      });
      return { signedToken: token, expiresAt: new Date(now() + GATE_TTL_MS).toISOString() };
    },
    /** Revoke every token whose record matches `pred` (the pack hook: retired wolves, removed machines). Cheap when nothing matches. Returns the revoked ids. */
    revokeWhere(pred: (t: TokenRecord) => boolean): string[] {
      if (!readTokens().some(pred)) return [];
      return mutate((s) => {
        const gone = s.tokens.filter(pred).map((t) => t.id);
        s.tokens = s.tokens.filter((t) => !pred(t));
        return gone;
      });
    },
    /** Record use: memory now, last-used.json shortly (debounced). Never touches tokens.json. */
    touch(id: string): void {
      lastUsed.set(id, new Date(now()).toISOString());
      dirty = true;
      timer ??= setTimeout(flush, LAST_USED_FLUSH_MS);
      timer.unref();
    },
    /** Ids of the live tokens (cached read; a corrupt file reads as none). */
    ids(): string[] {
      return readTokens().map((t) => t.id);
    },
    /** Write pending last-used data now (hub shutdown). */
    flush,
    list(): TokenView[] {
      const disk = readLastUsed();
      return load(file, files).tokens.map(({ hash: _h, ...rest }) => {
        const a = lastUsed.get(rest.id);
        const b = disk[rest.id];
        return { ...rest, lastUsedAt: a && (!b || a > b) ? a : (b ?? null) };
      });
    },
    revoke(id: string): boolean {
      return mutate((s) => {
        const n = s.tokens.length;
        s.tokens = s.tokens.filter((t) => t.id !== id);
        return s.tokens.length < n;
      });
    },
    /** Set or clear the owner flag on a console/browser token (host CLI only). Throws for an unknown or worker token. */
    setOwner(id: string, on: boolean): void {
      mutate((s) => {
        const t = s.tokens.find((x) => x.id === id);
        if (!t) throw new HubError("not_found", `no token ${id}`);
        if (t.kind === "worker") throw new HubError("invalid_request", "a worker token cannot be an owner");
        if (on) t.isOwner = true;
        else delete t.isOwner;
      });
    },
    /** Make the token whose secret is `secret` an owner (found by its sha256, never by label; host CLI only). "already" when it was one. Throws for an unknown or worker token. */
    setOwnerBySecret(secret: string): "promoted" | "already" {
      const h = sha256(secret);
      return mutate((s) => {
        const t = s.tokens.find((x) => eq(x.hash, h));
        if (!t) throw new HubError("not_found", "no token with that secret in this hub");
        if (t.kind === "worker") throw new HubError("invalid_request", "a worker token cannot be an owner");
        if (t.isOwner) return "already" as const;
        t.isOwner = true;
        return "promoted" as const;
      });
    },
    /**
     * Revoke a device (and with `cascade` every device it added, transitively through `mintedBy`), atomically under the lock. Refuses
     * (`conflict`, 409) when that would leave NO console-kind token: a stray tap must never need the host CLI to recover. Returns the
     * revoked records (empty: unknown id).
     */
    revokeDevice(id: string, cascade: boolean): TokenRecord[] {
      return mutate((s) => {
        const root = s.tokens.find((t) => t.id === id);
        if (!root) return [];
        const doomed = new Set([id]);
        if (cascade)
          for (let grew = true; grew;) {
            grew = false;
            for (const t of s.tokens)
              if (t.mintedBy && doomed.has(t.mintedBy) && !doomed.has(t.id) && t.kind !== "worker") {
                doomed.add(t.id);
                grew = true;
              }
          }
        const gone = s.tokens.filter((t) => doomed.has(t.id));
        if (gone.some((t) => t.kind === "console") && !s.tokens.some((t) => t.kind === "console" && !doomed.has(t.id)))
          throw new HubError(
            "conflict",
            "refusing to revoke the last console token: the console would lose its hub access and only the host CLI could recover it. Pair another console token first.",
          );
        if (gone.some((t) => t.isOwner) && !s.tokens.some((t) => t.isOwner && !doomed.has(t.id)))
          throw new HubError(
            "conflict",
            "refusing to revoke the last owner token: nothing could revoke other devices afterwards. Mark another token as owner on the host first (hubd tokens owner <id>).",
          );
        s.tokens = s.tokens.filter((t) => !doomed.has(t.id));
        return gone;
      });
    },
    /** Cheap change detector (mtime/size/inode) for the server's revoke watcher. */
    stamp,
  };
}
export type TokenStore = ReturnType<typeof createTokenStore>;
