import type { IncomingMessage } from "node:http";
import { isSafeSegment, type KbRoots } from "@wolfpack/kb-store/shared";
import { loadWorkState } from "@wolfpack/kb-store/client";
import { DEFAULT_WORKSPACE_SHAPE, roleCan, type Actor, type WorkspacePermission } from "@wolfpack/protocol";
import type { AuthIdentity, TokenStore } from "../services/auth/auth.js";
import { HubError, requestForbidden } from "./errors.js";
import { gateAssignee, gateRole } from "../services/work/work-write-gate.js";
import { readWorkspaceShape } from "../services/workspaces/workspace-shapes.js";
import { TOKEN_INFO, writeActor } from "./actor.js";
import type { createRegistry } from "../services/registry/registry.js";

/** True when the token `tokenId` in `all` carries the owner flag (shared by ownerCaller and hubRevokeDevice). */
export function callerIsOwner(all: readonly { id: string; isOwner?: boolean }[], tokenId: string): boolean {
  return all.some((t) => t.id === tokenId && !!t.isOwner);
}

export interface GateDeps {
  /** A getter: the registry is assigned after startup begins, never captured early. */
  registry: () => ReturnType<typeof createRegistry>;
  tokens: TokenStore;
  roots: KbRoots;
  dataDir: string;
  readBody: (req: IncomingMessage) => Promise<unknown>;
}

/** The caller and role gates every route handler shares. Error codes, messages and order are those of the old closure helpers. */
export function createGates(deps: GateDeps) {
  /** The role table decides a wolf's authority on a workspace (decision 0027); refused with request_forbidden, the code a wolf sees on owner-only work routes. */
  function requireRole(wolf: string, workspace: string, permission: WorkspacePermission, what: string): void {
    const roles = deps.registry().rolesOf(wolf);
    const role = roles && Object.hasOwn(roles, workspace) ? roles[workspace] : undefined;
    if (role === undefined || !roleCan(role, permission))
      throw requestForbidden(`${role ? `the ${role} role` : "no role"} on workspace ${JSON.stringify(workspace.slice(0, 60))} cannot ${what}`);
  }
  /**
   * A worker token's item write on /v1/work (work-wolfpack-AuW1yc4): the same rules as the legacy proxy (work-write-gate.ts), per item touched.
   * The wolf is X-Wolf or the host's only active wolf. Called inside the write queue after the idempotency replay check, so a refusal is not stored.
   * Owner/console tokens pass untouched. An item that does not exist is left to the handler's not_found.
   */
  function gateWorkerWrites(req: IncomingMessage, tokenActor: Actor, entries: { id: string; ops: Parameters<typeof gateAssignee>[2] }[]): void {
    if (!TOKEN_INFO.get(tokenActor)?.hostId) return; // a worker token (host-bound); owner and console tokens are never asked
    const named = req.headers["x-wolf"];
    const wolf = wolfActorFor(tokenActor, typeof named === "string" ? named : undefined).id;
    for (const e of entries) {
      const item = loadWorkState(deps.roots).get(e.id as never);
      if (!item) continue;
      gateRole(deps.registry().rolesOf(wolf), wolf, item.domain, "write-items");
      gateAssignee(item, wolf, e.ops);
    }
  }
  /** A worker's archive follows the workspace gate: `owner` means file a request, not write (as on the proxy). Before the queue: reads the shape file. */
  async function gateWorkerArchive(tokenActor: Actor, entries: { id: string; ops: { op: string }[] }[]): Promise<void> {
    if (!TOKEN_INFO.get(tokenActor)?.hostId) return;
    for (const e of entries) {
      if (!e.ops.some((o) => o.op === "archive")) continue;
      const item = loadWorkState(deps.roots).get(e.id as never);
      if (!item) continue;
      const gates = (await readWorkspaceShape(deps.dataDir, String(item.domain)).catch(() => undefined))?.gates ?? DEFAULT_WORKSPACE_SHAPE.gates;
      if (gates.archive === "owner")
        throw requestForbidden("this workspace needs the owner to approve this; file an approval request (POST /v1/work/:id/requests) instead");
    }
  }
  /**
   * The wolf a request acts as. Operator/console tokens: the token's actor, unchanged. Worker token: the token's actor is its HOST, so it
   * may act for any ACTIVE wolf the registry places on that host (`named`, or the host's only active wolf when none is named; several = 400); a wolf on
   * another host, an unregistered or retired wolf is 403 `forbidden`.
   */
  function wolfActorFor(actor: Actor, named?: string): Actor {
    const info = TOKEN_INFO.get(actor);
    if (!info?.hostId) return actor;
    const wolves = deps.registry().list("wolves") as { name: string; host?: string; status?: string }[];
    // A wolf-scoped token acts as its own wolf and no other (06 section 5); a machine-scoped or legacy host token as any active wolf of its machine.
    const own = info.scope?.kind === "wolf" ? info.scope.wolf : undefined;
    if (own !== undefined && named !== undefined && named !== own)
      throw new HubError("forbidden", `this wolf token cannot act for wolf ${JSON.stringify(String(named)).slice(0, 60)}`);
    let wolf = named ?? own;
    if (wolf === undefined) {
      const mine = wolves.filter((w) => w.host === info.hostId && w.status === "active");
      if (mine.length > 1) throw new HubError("invalid_request", "this host has several active wolves: name the one this request acts for");
      if (mine.length === 0) throw new HubError("forbidden", "this worker host has no active wolf to act for");
      wolf = mine[0]!.name;
    }
    const w = wolves.find((x) => x.name === wolf);
    if (!w || w.status !== "active" || w.host !== info.hostId)
      throw new HubError("forbidden", `this worker host cannot act for wolf ${JSON.stringify(String(wolf)).slice(0, 60)}`);
    const out: Actor = { id: wolf, kind: "wolf" };
    TOKEN_INFO.set(out, info);
    return out;
  }
  /** The optional `{wolf}` a worker token's claim/unclaim names. Read whenever a body is present (Content-Length > 0 or Transfer-Encoding set; same cap as other JSON bodies); invalid JSON is 400. */
  async function namedWolf(req: IncomingMessage, actor: Actor): Promise<string | undefined> {
    if (!TOKEN_INFO.get(actor)?.hostId) return undefined;
    const hasBody = Number(req.headers["content-length"]) > 0 || req.headers["transfer-encoding"] !== undefined;
    if (!hasBody) return undefined;
    const b = await deps.readBody(req);
    if (b === undefined || b === null) return undefined;
    if (typeof b !== "object" || Array.isArray(b)) throw new HubError("invalid_request", "body must be a JSON object");
    const w = (b as { wolf?: unknown }).wolf;
    if (w !== undefined && typeof w !== "string") throw new HubError("invalid_request", "wolf must be a string");
    return w;
  }

  /** The wolf a receipts/check request is about: query `wolf`, else (worker token) the host's only active wolf; an operator must name it. */
  function receiptWolf(req: IncomingMessage, url: URL): string {
    const named = url.searchParams.get("wolf") ?? undefined;
    const actor = writeActor(req);
    if (TOKEN_INFO.get(actor)?.hostId) return wolfActorFor(actor, named).id; // worker: only an active wolf of its host
    if (actor.kind === "wolf") {
      if (named !== undefined && named !== actor.id) throw new HubError("forbidden", "a wolf may only read its own contributions");
      return actor.id;
    }
    if (named === undefined) throw new HubError("invalid_request", "name the wolf (query wolf=<name>)");
    if (!isSafeSegment(named) || !/^[a-z0-9][a-z0-9._-]*$/.test(named)) throw new HubError("invalid_request", "bad wolf name");
    return named;
  }

  /** Device management is an ALLOWLIST: console and browser tokens only (a worker token, or any future kind, gets 403). Returns the verified identity. */
  function deviceCaller(identity: AuthIdentity | undefined): AuthIdentity & { tokenId: string } {
    if (!identity || (identity.kind !== "console" && identity.kind !== "browser"))
      throw new HubError("forbidden", "only a console or browser token can manage devices");
    if (!identity.tokenId) throw new Error("invariant: an authenticated identity always carries its token id"); // a 500, never a silent fallback
    return { ...identity, tokenId: identity.tokenId };
  }
  /** Owner-only calls: the caller must be a console/browser token flagged isOwner (set on the host CLI). Else 403. */
  function ownerCaller(identity: AuthIdentity | undefined): AuthIdentity & { tokenId: string } {
    const caller = deviceCaller(identity);
    if (!callerIsOwner(deps.tokens.list(), caller.tokenId)) throw new HubError("forbidden", "only an owner device can do this");
    return caller;
  }
  /** Pack writes (pack, machine and wolf routes): a console token, or an owner-flagged browser token (the owner's paired phone or desktop), acting as the operator. Worker and non-owner browser tokens are 403. */
  function packWriter(req: IncomingMessage, identity: AuthIdentity | undefined): Actor {
    const ownerBrowser = identity?.kind === "browser" && !!identity.tokenId && callerIsOwner(deps.tokens.list(), identity.tokenId);
    if (!identity || (identity.kind !== "console" && !ownerBrowser))
      throw new HubError("forbidden", "only a console token or an owner device can change the pack");
    const actor = writeActor(req);
    if (actor.kind !== "operator") throw new HubError("forbidden", "pack writes need an operator actor");
    return actor;
  }

  return { requireRole, gateWorkerWrites, gateWorkerArchive, wolfActorFor, namedWolf, receiptWolf, deviceCaller, ownerCaller, packWriter };
}
export type Gates = ReturnType<typeof createGates>;
