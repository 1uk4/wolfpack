import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  finishSignIn,
  GatewayError,
  revokeToken,
  startSignIn,
  tokenKeeper,
  type SignInStart,
  type StoredSignIn,
  type TokenKeeper,
  type ToolListing,
} from "@wolfpack/gateway";
import { SignInOfferSchema, type AckConnectionChangeBody, type SignInChange, type SignInOffer } from "@wolfpack/protocol";
import type { SealPort } from "../ports/connections.js";
import { MARKS_MAX, type ConnectionRecord, type createDenStore } from "./den-store.js";
import { failureOf, signInFailureOf, signInNotOpen, type Failure } from "./failures.js";
import { createSignInStore } from "./token-store.js";

const ATTEMPT_MS = 10 * 60_000;
const STEP_MS = 30_000;
const START_MS = 60_000;
const REVOKE_MS = 5_000;

export interface OAuthPort {
  startSignIn: typeof startSignIn;
  finishSignIn: typeof finishSignIn;
  revokeToken: typeof revokeToken;
  tokenKeeper: typeof tokenKeeper;
}

export const systemOAuth: OAuthPort = { startSignIn, finishSignIn, revokeToken, tokenKeeper };

type Change<K extends SignInChange["kind"]> = Extract<SignInChange, { kind: K }>;
type SignInRecord = Extract<ConnectionRecord, { auth: "oauth" }>;

interface SignInHost {
  records(): Map<string, ConnectionRecord>;
  store: ReturnType<typeof createDenStore>;
  probe(record: SignInRecord, token: string): Promise<ToolListing>;
  adopt(record: SignInRecord, listing: ToolListing): Promise<void>;
  retire(id: string): void;
  log(line: string): void;
}

export interface SignInsOptions {
  den: string;
  wolf: string;
  seal: SealPort;
  oauth: OAuthPort;
  now: () => number;
  stopping: AbortSignal;
  host: SignInHost;
}

/** Holds the verifier and state, so it lives in memory only. */
interface Attempt {
  id: string;
  url: string;
  attempt: SignInStart["attempt"];
  offer: SignInOffer;
}

const failed = (failure: Failure): AckConnectionChangeBody => ({ ok: false, ...failure });
const refused = (reason: Failure["reason"], message: string) => failed({ reason, message });
const stale = () => failed(signInNotOpen);
const usesKey = () => refused("address_refused", "this connection uses a key, or another address; disconnect it and add it again");
const refusedAgain = () => new GatewayError("needs_sign_in", "the service refused a renewed sign-in; sign in again");
const wrongKey = (e: unknown) => e instanceof GatewayError && e.kind === "wrong_key";

function acceptable(offer: SignInOffer, privateOrigin: string | undefined): boolean {
  const safe = (address: string) => {
    const { protocol, origin } = new URL(address);
    return protocol === "https:" || origin === privateOrigin;
  };
  return SignInOfferSchema.safeParse(offer).success && [offer.authorizeUrl, offer.issuer, offer.tokenOrigin].every(safe);
}

export function createSignIns({ den, wolf, seal, oauth, now, stopping, host }: SignInsOptions) {
  const attempts = new Map<string, Attempt>();
  const renewedAfterCall = new Map<string, string>();
  let held: TokenKeeper | undefined;
  let quitting = false;

  function keeper(): TokenKeeper {
    host.records();
    if (held) return held;
    held = oauth.tokenKeeper(createSignInStore(den));
    if (quitting) void held.stop();
    return held;
  }

  const hasTokens = (id: string) => existsSync(join(den, "connections", "tokens", `${id}.json`));

  async function revoke(signIn: Pick<StoredSignIn, "session" | "tokens"> | undefined): Promise<boolean> {
    if (!signIn) return true;
    const { session, tokens } = signIn;
    const limits = { timeoutMs: REVOKE_MS, signal: AbortSignal.any([stopping, AbortSignal.timeout(REVOKE_MS)]) };
    const answers = await Promise.allSettled([
      ...(tokens.refreshToken === undefined ? [] : [oauth.revokeToken(session, tokens.refreshToken, "refresh_token", limits)]),
      oauth.revokeToken(session, tokens.accessToken, "access_token", limits),
    ]);
    return answers.every((a) => a.status === "fulfilled" && a.value);
  }

  function unfit(change: Change<"sign_in_start" | "sign_in_finish">): AckConnectionChangeBody | undefined {
    const record = host.records().get(change.connectionId);
    const marks = host.store.marks();
    if (marks[change.connectionId]?.disconnectedAt !== undefined) return refused("replay", "this service was disconnected; add it again");
    if (!record && !marks[change.connectionId] && Object.keys(marks).length >= MARKS_MAX)
      return refused("store_failed", "the wolf has too many disconnected services to sign in to another; see its log");
    if (record && (record.auth !== "oauth" || record.url !== change.url)) return usesKey();
    return undefined;
  }

  async function start(change: Change<"sign_in_start">, reached: () => void): Promise<AckConnectionChangeBody | undefined> {
    const no = unfit(change);
    if (no) return no;
    const id = change.connectionId;
    const live = attempts.get(id);
    if (live?.id === change.changeId) return { ok: true, signIn: live.offer };
    attempts.delete(id);
    reached();
    let made: SignInStart;
    try {
      const service = { url: change.url, approvedPrivateOrigin: change.privateOrigin };
      made = await oauth.startSignIn({ service, timeoutMs: STEP_MS, signal: AbortSignal.any([stopping, AbortSignal.timeout(START_MS)]) });
    } catch (e) {
      return stopping.aborted ? undefined : failed(signInFailureOf("start", e));
    }
    const { authorizeUrl, issuer, tokenOrigin, attempt } = made;
    const offer: SignInOffer = { authorizeUrl, issuer, tokenOrigin, expiresAt: new Date(now() + ATTEMPT_MS).toISOString() };
    if (!acceptable(offer, change.privateOrigin)) return refused("address_refused", "the service's sign-in addresses cannot be used; they must be https");
    attempts.set(id, { id: change.changeId, url: change.url, attempt, offer });
    return { ok: true, signIn: offer };
  }

  async function finish(change: Change<"sign_in_finish">, privateKey: Uint8Array, reached: () => void): Promise<AckConnectionChangeBody | undefined> {
    const no = unfit(change);
    if (no) return no;
    const id = change.connectionId;
    const old = host.records().get(id);
    if (old?.auth === "oauth" && old.attemptId === change.attemptId) return { ok: true };
    const live = attempts.get(id);
    if (!live || live.id !== change.attemptId || live.url !== change.url || Date.parse(live.offer.expiresAt) <= now()) return stale();
    let pasted: string;
    try {
      pasted = (await seal.unseal(privateKey, change.sealed, seal.signInSealContext({ ...change, wolf }))).key;
    } catch {
      return refused("bad_seal", "the sealed address could not be opened; paste it again");
    }
    reached();
    let signedIn: Awaited<ReturnType<OAuthPort["finishSignIn"]>>;
    try {
      signedIn = await oauth.finishSignIn(live.attempt, pasted, { timeoutMs: STEP_MS, signal: stopping, revokeRefused: !old });
    } catch (e) {
      if (!(e instanceof GatewayError && e.kind === "wrong_address")) attempts.delete(id);
      return stopping.aborted ? undefined : failed(signInFailureOf("finish", e));
    }
    attempts.delete(id);
    const next: SignInRecord = {
      id,
      auth: "oauth",
      changeId: change.changeId,
      attemptId: change.attemptId,
      url: change.url,
      ...(change.privateOrigin ? { privateOrigin: change.privateOrigin } : {}),
    };
    let listing: ToolListing;
    try {
      listing = await host.probe(next, signedIn.tokens.accessToken);
    } catch (e) {
      if (stopping.aborted) return undefined;
      // With an older sign-in, revoking could end that one too.
      if (!old) await revoke(signedIn);
      return failed(failureOf(e));
    }
    try {
      // Tokens first: a record without them would pass for a sign-in that worked.
      await keeper().keep(id, signedIn.session, signedIn.tokens);
      // Before the record: a record without `marks.json` is loaded by no later start.
      const marks = host.store.marks();
      host.store.writeMarks({ ...marks, [id]: { ...marks[id] } });
      host.store.save(next, host.log);
    } catch (e) {
      if (!old)
        await keeper()
          .forget(id)
          .finally(() => revoke(signedIn));
      throw e;
    }
    await host.adopt(next, listing);
    return { ok: true };
  }

  async function signOut({ connectionId: id, changeId }: Change<"sign_out">): Promise<AckConnectionChangeBody> {
    const record = host.records().get(id);
    const answer = (revoked: boolean): AckConnectionChangeBody =>
      revoked ? { ok: true } : refused("revoke_failed", "signed out on the wolf, but the service did not confirm that it ended the sign-in");
    const mark = (revoked?: boolean) => {
      try {
        const marks = host.store.marks();
        if (!known && Object.keys(marks).length >= MARKS_MAX) return;
        host.store.writeMarks({ ...marks, [id]: { ...marks[id], signedOut: { changeId, revoked } } });
      } catch (e) {
        host.log(`could not note the sign-out of ${id}: ${e instanceof Error ? e.message : "unknown"}`);
      }
    };
    let marked: ReturnType<typeof host.store.marks>[string] | undefined;
    let readable = true;
    try {
      marked = host.store.marks()[id];
    } catch {
      readable = false;
    }
    const known = record !== undefined || hasTokens(id) || marked !== undefined;
    const before = marked?.signedOut;
    const resumed = before?.changeId === changeId;
    if (resumed && before.revoked !== undefined) return answer(before.revoked);
    if (record && record.auth !== "oauth") return usesKey();
    // The mark is written after the record is removed: a record beside it is a newer sign-in.
    if (resumed && record) {
      mark(false);
      return answer(false);
    }
    if (!resumed) attempts.delete(id);
    host.retire(id);
    host.store.remove(id);
    if (!resumed) mark();
    const nothingHeld = readable && !resumed && !hasTokens(id);
    const gone = await keeper().forget(id);
    const revoked = gone === undefined ? nothingHeld : await revoke(gone);
    mark(revoked);
    return answer(revoked);
  }

  return {
    start,
    finish,
    signOut,
    renewing: () => held?.renewing() ?? false,
    stop(): Promise<void> {
      quitting = true;
      return held?.stop() ?? Promise.resolve();
    },

    /** `remove` takes the connection's own record; it runs first, so nothing more is sent. */
    async disconnect(id: string, remove: () => void): Promise<void> {
      const held = hasTokens(id);
      const signedIn = held || host.records().get(id)?.auth === "oauth";
      attempts.delete(id);
      try {
        remove();
      } finally {
        const gone = signedIn ? await keeper().forget(id) : undefined;
        if (gone ? !(await revoke(gone)) : held) host.log(`the service did not revoke the sign-in of ${id}`);
      }
    },

    /** Runs `send` with the token; after a 401 once more with a renewed one. `send` must not throw once a tool call has left. */
    async use<T>(id: string, signal: AbortSignal, send: (token: string) => Promise<T>): Promise<T> {
      const token = await keeper().accessToken(id, { signal });
      try {
        return await send(token);
      } catch (e) {
        if (!wrongKey(e)) throw e;
        const renewed = await keeper().accessToken(id, { rejected: token, signal });
        return await send(renewed).catch((again: unknown) => {
          throw wrongKey(again) ? refusedAgain() : again;
        });
      }
    },

    async tokens(id: string): Promise<string[]> {
      const signIn = await createSignInStore(den).read(id);
      return signIn ? [signIn.tokens.accessToken, ...(signIn.tokens.refreshToken === undefined ? [] : [signIn.tokens.refreshToken])] : [];
    },

    worked: (id: string) => void renewedAfterCall.delete(id),

    /** After a call was refused with `rejected`. A token that this made and that is refused too needs the owner. */
    async renew(id: string, rejected: string, signal: AbortSignal): Promise<void> {
      if (renewedAfterCall.get(id) === rejected) throw refusedAgain();
      renewedAfterCall.set(id, await keeper().accessToken(id, { rejected, signal }));
    },
  };
}
