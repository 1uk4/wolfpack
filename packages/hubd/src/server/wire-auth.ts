/** Token store, revoke fan-out, token-file watcher and the bearer check (wiring moved verbatim out of createHubServer). */
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseTokenScope } from "@wolfpack/protocol";
import { createTokenStore, actorOf, parsedScopeOf, type AuthIdentity } from "../services/auth/auth.js";
import { createAuthLimits } from "./auth-limits.js";
import { LEGACY_REFUSED, TOKEN_ACTOR, TOKEN_INFO } from "./actor.js";
import type { PackSummary } from "../services/health/health.js";
import type { HubOptions } from "../server.js";

export interface WireAuthDeps {
  packId: string;
  presence: { stop(): void };
  /** Late: the pack summary exists only once the link is built. */
  packSummary: () => PackSummary | undefined;
}

export function wireAuth(opts: HubOptions, d: WireAuthDeps) {
  const { packId, presence } = d;
  const authLimits = createAuthLimits(() => (opts.now ?? Date.now)());
  const tokens = createTokenStore(opts.dataDir, opts.now, { waitMs: opts.authLockWaitMs ?? 0, staleMs: opts.authLockStaleMs }, packId);
  /** Open SSE responses per token id, so a revoke can close them. */
  const streams = new Map<string, Set<ServerResponse>>();
  const revokeListeners = new Set<(tokenId: string) => void>();
  const known = new Set<string>(tokens.ids()); // token ids seen live (file scans + authentications)
  const fireRevoked = (id: string) => {
    known.delete(id);
    for (const l of [...revokeListeners]) {
      try {
        l(id);
      } catch (e) {
        console.error("hubd: onRevoke listener failed:", e);
      }
    }
  };
  // The SSE close is the first onRevoke subscriber.
  revokeListeners.add((id) => {
    for (const r of [...(streams.get(id) ?? [])]) r.destroy();
    streams.delete(id);
  });
  const sweepRevoked = () => {
    const live = new Set(tokens.ids());
    for (const id of [...known]) if (!live.has(id)) fireRevoked(id);
    for (const id of live) known.add(id);
  };
  let stamp = tokens.stamp();
  const watcher = setInterval(() => {
    try {
      const now = tokens.stamp();
      if (now === stamp) return;
      stamp = now;
      d.packSummary()?.labelsChanged();
      sweepRevoked();
    } catch (e) {
      console.error("hubd: token watch failed:", e);
    }
  }, opts.authPollMs ?? 1000);
  watcher.unref();
  const stopWatcher = () => {
    clearInterval(watcher);
    authLimits.stop();
    presence.stop();
  };
  const tokensFlush = () => tokens.flush();
  /** The shared check for dispatch AND the coming HTTP `upgrade` path. */
  const legacySeen = new Set<string>(); // token ids already logged (bounded), so the warning is once per token, not per request
  function authenticate(req: IncomingMessage): AuthIdentity | null {
    const h = req.headers.authorization;
    if (typeof h === "string" && /^bearer /i.test(h)) {
      const verified = tokens.verifyFull(h.slice(7).trim());
      if (!verified) return null;
      const rec = verified.rec;
      if (rec.kind === "worker" && !rec.scope) {
        if (opts.refuseLegacyTokens) {
          if (legacySeen.size < 1000 && !legacySeen.has(rec.id)) console.warn(`hubd: refused scope-less worker token id=${rec.id} label=${JSON.stringify(rec.label).slice(0, 80)}: re-pair this machine`);
          legacySeen.add(rec.id);
          LEGACY_REFUSED.add(req);
          return null;
        }
        if (legacySeen.size < 1000 && !legacySeen.has(rec.id)) {
          legacySeen.add(rec.id);
          console.warn(`hubd: scope-less worker token used id=${rec.id} label=${JSON.stringify(rec.label).slice(0, 80)}: re-pair this machine before HUBD_REFUSE_LEGACY_TOKENS=1`);
        }
      }
      const scope = parsedScopeOf(rec);
      const actor = actorOf(rec);
      TOKEN_ACTOR.set(req, actor);
      TOKEN_INFO.set(actor, { tokenId: rec.id, ...(rec.hostId ? { hostId: rec.hostId } : {}), scope });
      known.add(rec.id);
      tokens.touch(rec.id);
      return { tokenId: rec.id, kind: rec.kind, ...(rec.hostId ? { hostId: rec.hostId } : {}), owner: rec.owner, scope, ...(rec.scope ? { explicitScope: true } : {}), ...(verified.gate ? { gate: true } : {}) };
    }
    return null;
  }
  const onRevoke = (l: (tokenId: string) => void) => {
    revokeListeners.add(l);
    return () => void revokeListeners.delete(l);
  };
  return { authLimits, tokens, streams, revokeListeners, fireRevoked, authenticate, onRevoke, stopWatcher, tokensFlush };
}

export type WiredAuth = ReturnType<typeof wireAuth>;
