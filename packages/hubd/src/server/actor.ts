import type { IncomingMessage } from "node:http";
import type { Actor, ParsedTokenScope } from "@wolfpack/protocol";
import { HubError } from "./errors.js";

/** Requests whose bearer was a legacy host-scoped worker token refused by `refuseLegacyTokens`. */
export const LEGACY_REFUSED = new WeakSet<IncomingMessage>();

/** Requests authenticated with a bearer token -> the actor the token maps to. */
export const TOKEN_ACTOR = new WeakMap<object, Actor>();
/** The token behind a token-derived actor object (same object reaches the work writer), for attribution. */
export const TOKEN_INFO = new WeakMap<Actor, { tokenId: string; hostId?: string; scope?: ParsedTokenScope }>();

/**
 * The actor of a request: the one its bearer token maps to (see actorOf), or `undefined` when the request carries no verified token.
 * Nothing the client sends (headers, body) can name or change it.
 */
export function assertedActor(req: Pick<IncomingMessage, "headers">): Actor | undefined {
  return TOKEN_ACTOR.get(req);
}

/** The actor of a READ: the token's one, else the `system` default. */
export function readActor(req: Pick<IncomingMessage, "headers">): Actor {
  return assertedActor(req) ?? SYSTEM_ACTOR;
}

/**
 * The actor of a MUTATING route (work writes, claim, ...): an authenticated token is REQUIRED (400 `invalid_request` when missing; dispatch already answers 401 first).
 * `ownerOnly` (owner-only operations) additionally requires kind `operator` (403 `forbidden` otherwise).
 */
export function writeActor(req: Pick<IncomingMessage, "headers">, opts: { ownerOnly?: boolean; message?: string } = {}): Actor {
  const actor = assertedActor(req);
  if (!actor) throw new HubError("invalid_request", "an authenticated token is required on this route");
  if (opts.ownerOnly && actor.kind !== "operator") throw new HubError("forbidden", opts.message ?? "this operation is owner-only (actor kind operator)");
  return actor;
}

/** hubd's own identity for its internal jobs and unattributed reads; never accepted from a client. */
export const SYSTEM_ACTOR: Actor = { id: "system", kind: "system" };

export const LEGACY_TOKEN_MESSAGE = "this machine's token is host-scoped and no longer accepted: re-pair the machine (wolfpack pair) to get a scoped token";
