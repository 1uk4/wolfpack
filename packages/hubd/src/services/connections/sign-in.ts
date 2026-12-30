import { randomUUID } from "node:crypto";
import type { AckConnectionChangeBody, Connection, ConnectionFailureReason, FinishSignInBody, SignInChange, StartSignInBody } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import type { StoredConnection, WolfState } from "./connection-files.js";

const conflict = (m: string) => new HubError("conflict", m);

type Core = {
  load: (wolf: string) => WolfState;
  commit: (wolf: string, edit: (draft: WolfState) => void) => void;
  commitSealed: (wolf: string, body: { changeId: string; sealed: string }, edit: (draft: WolfState) => void) => void;
  find: (state: WolfState, id: string) => StoredConnection;
  view: (wolf: string, c: StoredConnection) => Connection;
  checkUnused: (wolf: string, changeId: string) => void;
  checkDelivery: (wolf: string, body: { fingerprint: string; changeId: string }) => void;
  stamp: () => string;
  now: () => number;
  revoke: (wolf: string, connectionId: string, reason: string) => void;
};

const ANSWER_IN_FLIGHT_MS = 5 * 60_000;
const LONGEST_ATTEMPT_MS = 60 * 60_000;

export const finishIsOver = (c: StoredConnection, now: number) =>
  c.pending?.kind === "sign_in_finish" && (!c.signIn || Date.parse(c.signIn.expiresAt) + ANSWER_IN_FLIGHT_MS <= now);

function isGooglePage(address: string): boolean {
  const { origin, username, password } = new URL(address);
  return origin === "https://accounts.google.com" && !username && !password;
}

const wait = (c: StoredConnection) => {
  if (c.state !== "connected") c.state = "waiting";
};
const settle = (c: StoredConnection) => {
  if (c.state === "waiting") c.state = "needs_sign_in";
};

export const ackSignIn = {
  start(c: StoredConnection, attempt: { changeId: string; privateOrigin?: string }, body: AckConnectionChangeBody, now: number): void {
    settle(c);
    if (!body.ok) return;
    if (!body.signIn) throw new HubError("invalid_request", "a sign-in start is answered with its address");
    const { authorizeUrl, issuer, tokenOrigin } = body.signIn;
    for (const { protocol, origin } of [authorizeUrl, issuer, tokenOrigin].map((address) => new URL(address)))
      if (protocol !== "https:" && origin !== attempt.privateOrigin)
        throw new HubError("invalid_request", "a sign-in address must be https, or on the approved private origin");
    if (c.service === "google" && !isGooglePage(authorizeUrl)) throw new HubError("invalid_request", "a Google sign-in page must be on accounts.google.com");
    const expiresAt = new Date(Math.min(Date.parse(body.signIn.expiresAt), now + LONGEST_ATTEMPT_MS)).toISOString();
    c.signIn = { ...body.signIn, expiresAt, attemptId: attempt.changeId, ...(attempt.privateOrigin ? { privateOrigin: attempt.privateOrigin } : {}) };
    delete c.failure;
  },
  failed(c: StoredConnection, reason: ConnectionFailureReason): void {
    settle(c);
    if (reason !== "wrong_address") delete c.signIn;
  },
};

export function signInChange(c: StoredConnection, target: Omit<Extract<SignInChange, { kind: "sign_in_start" }>, "kind">, sealed: string): SignInChange {
  return { kind: "sign_in_finish", ...target, attemptId: c.signIn!.attemptId, sealed };
}

export function createSignInOps({ load, commit, commitSealed, find, view, checkUnused, checkDelivery, stamp, now, revoke }: Core) {
  const signingIn = (wolf: string, id: string): StoredConnection => {
    const c = find(load(wolf), id);
    if (c.auth !== "oauth") throw conflict("this connection uses a key, not a sign-in");
    if (c.state === "disconnecting") throw conflict("this connection is being disconnected");
    return c;
  };
  const current = (wolf: string, id: string) => view(wolf, find(load(wolf), id));
  return {
    startSignIn(wolf: string, id: string, body: StartSignInBody): Connection {
      const cur = signingIn(wolf, id);
      if (body.privateOrigin !== undefined && body.privateOrigin !== new URL(cur.url).origin)
        throw new HubError("invalid_request", "the approval must name the origin of the address");
      checkUnused(wolf, body.changeId);
      commit(wolf, (d) => {
        const c = find(d, id);
        const privateOrigin = body.privateOrigin ?? c.privateOrigin;
        d.usedChangeIds.push(body.changeId);
        c.pending = { kind: "sign_in_start", changeId: body.changeId, ...(privateOrigin ? { privateOrigin } : {}), seq: ++d.seq };
        delete c.signIn;
        delete c.failure;
        wait(c);
        c.updatedAt = stamp();
      });
      return current(wolf, id);
    },

    finishSignIn(wolf: string, id: string, body: FinishSignInBody): Connection {
      const { signIn } = signingIn(wolf, id);
      if (signIn?.attemptId !== body.attemptId || Date.parse(signIn.expiresAt) <= now()) throw conflict("that sign-in is over; start again");
      checkDelivery(wolf, body);
      revoke(wolf, id, "Signed in again.");
      commitSealed(wolf, body, (d) => {
        const c = find(d, id);
        d.usedChangeIds.push(body.changeId);
        const { privateOrigin } = signIn;
        c.pending = { kind: "sign_in_finish", changeId: body.changeId, ...(privateOrigin ? { privateOrigin } : {}), seq: ++d.seq };
        delete c.failure;
        wait(c);
        c.updatedAt = stamp();
      });
      return current(wolf, id);
    },

    signOut(wolf: string, id: string): Connection {
      if (signingIn(wolf, id).state === "off") return current(wolf, id);
      const changeId = `ch-${randomUUID()}`;
      revoke(wolf, id, "Signed out.");
      commit(wolf, (d) => {
        const c = find(d, id);
        d.usedChangeIds.push(changeId);
        c.state = "off";
        c.hasKey = false;
        c.allow = [];
        delete c.seedRules;
        delete c.ask;
        c.capturedAt = null;
        delete c.omitted;
        delete c.pending;
        delete c.signIn;
        delete c.failure;
        c.signingOut = { changeId, seq: ++d.seq };
        c.updatedAt = stamp();
      });
      return current(wolf, id);
    },
  };
}
