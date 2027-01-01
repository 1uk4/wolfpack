import { HubError, v1Error } from "../errors.js";
import { installScript } from "../pages/install-script.js";
import { pairPageHtml } from "../pages/pair-page.js";
import { scopeOfRecord } from "../../services/auth/auth.js";
import { IssueTokenRequestSchema, MintPairingCodeRequestSchema, PairRequestSchema } from "@wolfpack/protocol";
import { PAIR_FAILS_PER_MIN } from "../auth-limits.js";
import { callerIsOwner } from "../gates.js";
import { parseBody, send } from "../http.js";
import type { Handler } from "../router.js";

const auditLabel = (l: string) => JSON.stringify(l.slice(0, 40));

/** The route names this module registers (ctx-free, for the route-table guard). */
/** The wire shape of the signing key: kid and the PEM string (PairResponseSchema), not the store's object. */
function pairKey(k: { kid: string; publicKeyPem: string }) {
  return { kid: k.kid, publicKey: k.publicKeyPem };
}

export const AUTH_ROUTE_NAMES = [
  "hubPairPage",
  "hubInstall",
  "hubPair",
  "hubListDevices",
  "hubRevokeDevice",
  "hubMintPairingCode",
  "hubIssueToken",
  "hubGateToken",
] as const;
type AuthRouteName = (typeof AUTH_ROUTE_NAMES)[number];

const routes: Record<AuthRouteName, Handler> = {
  hubPairPage: async (ctx, { res }) => {
    const html = pairPageHtml(ctx.consoleUrl);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(html),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
    });
    return void res.end(html);
  },
  hubInstall: async (ctx, { res }) => {
    const script = installScript(ctx.health!.self().channel);
    res.writeHead(200, {
      "Content-Type": "text/x-shellscript; charset=utf-8",
      "Content-Length": Buffer.byteLength(script),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    return void res.end(script);
  },
  hubPair: async (ctx, { req, res }) => {
    const addr = req.socket.remoteAddress ?? "?"; // the socket peer; X-Forwarded-For is deliberately NOT trusted
    const t = ctx.now();
    // NOTE: the failure bucket is keyed on the socket peer. Behind a local reverse proxy (tailscale serve) every request is 127.0.0.1, so the bucket is GLOBAL (see RUNBOOK 5b).
    if (ctx.authLimits.pairFailureCount(addr, t) >= PAIR_FAILS_PER_MIN) {
      console.log(`hubd: pairing redeem rate-limited remote=${addr}`);
      res.setHeader("Retry-After", "60");
      return send(res, 429, v1Error("rate_limited", "too many failed pairing attempts; retry in a minute").body);
    }
    const body = parseBody(PairRequestSchema, await ctx.readBody(req));
    try {
      const out = ctx.tokens.redeem(body.code, body.label, body.kind, body.hostId);
      console.log(`hubd: paired token ${out.tokenId} kind=${out.kind} label=${JSON.stringify(out.label)}${out.hostId ? ` hostId=${out.hostId}` : ""}`);
      return send(res, 200, {
        token: out.token,
        tokenId: out.tokenId,
        ...(out.hostId ? { hostId: out.hostId } : {}),
        ...(out.signedToken ? { signedToken: out.signedToken, ...pairKey(ctx.tokens.publicKey()) } : {}),
      });
    } catch (e) {
      if (e instanceof HubError && e.code === "unauthenticated") ctx.authLimits.recordPairFailure(addr, t);
      if (e instanceof HubError) console.log(`hubd: pairing redeem refused reason=${e.message} kind=${body.kind ?? "console"} remote=${addr}`); // never the code
      throw e;
    }
  },
  hubListDevices: async (ctx, { res, identity }) => {
    const caller = ctx.gates.deviceCaller(identity);
    const all = ctx.tokens.list();
    const labelOf = new Map(all.map((t) => [t.id, t.label]));
    const devices = all
      .filter((t) => t.kind !== "worker" || t.scope)
      .map((t) => ({
        id: t.id,
        label: t.label,
        kind: t.kind,
        scope: scopeOfRecord(t),
        createdAt: t.createdAt,
        lastUsedAt: t.lastUsedAt,
        self: t.id === caller.tokenId,
        addedBy: (t.mintedBy && labelOf.get(t.mintedBy)) || null,
        addedById: t.mintedBy ?? null,
        isOwner: !!t.isOwner,
      }));
    return send(res, 200, { items: devices, next: null });
  },
  hubRevokeDevice: async (ctx, { res, url, params, identity }) => {
    const caller = ctx.gates.deviceCaller(identity);
    ctx.authLimits.deviceMutationLimit(caller.tokenId, ctx.now());
    const cascade = url.searchParams.get("cascade") === "1";
    const all = ctx.tokens.list();
    const target = all.find((t) => t.id === params.id && (t.kind !== "worker" || t.scope)); // a scoped wolf/machine token can be revoked here; a legacy host token cannot
    if (!target) throw new HubError("not_found", "no such device");
    if (!callerIsOwner(all, caller.tokenId)) {
      // not an owner: only itself and the devices descended from it through mintedBy
      const mine = new Set([caller.tokenId]);
      for (let grew = true; grew;) {
        grew = false;
        for (const t of all)
          if (t.mintedBy && mine.has(t.mintedBy) && !mine.has(t.id)) {
            mine.add(t.id);
            grew = true;
          }
      }
      if (!mine.has(target.id)) throw new HubError("forbidden", "you can revoke only this device and the devices it added; only an owner device can revoke it");
      // what the revoke would remove (the target, plus its descendants on a cascade) must hold no owner
      const doomed = new Set([target.id]);
      if (cascade)
        for (let grew = true; grew;) {
          grew = false;
          for (const t of all)
            if (t.mintedBy && doomed.has(t.mintedBy) && !doomed.has(t.id) && t.kind !== "worker") {
              doomed.add(t.id);
              grew = true;
            }
        }
      if (all.some((t) => doomed.has(t.id) && t.isOwner)) throw new HubError("forbidden", "only an owner device can revoke an owner device");
    }
    const gone = ctx.tokens.revokeDevice(target.id, cascade); // 409 conflict when it would remove the last console token
    const ids = gone.map((t) => t.id);
    console.log(
      `hubd: token ${caller.tokenId} revoked ${ids.length} device(s) ${ids.join(",")} label=${auditLabel(target.label)}${cascade ? " (cascade)" : ""}${ids.includes(caller.tokenId) ? " (incl. itself)" : ""}`,
    );
    return send(res, 200, { revoked: target.id, self: ids.includes(caller.tokenId), cascaded: ids.filter((i) => i !== target.id) });
  },
  hubMintPairingCode: async (ctx, { req, res, identity }) => {
    // CSRF: a cross-site page cannot call this. It needs `Authorization: Bearer` (never a cookie, see authenticate) and the body must be JSON
    // (readBody), so a plain cross-origin form/fetch cannot attach the credential; the console also requires its own bearer on /api/devices/pairing-code.
    const device = ctx.gates.deviceCaller(identity); // auth before the body is read or parsed
    const body = parseBody(MintPairingCodeRequestSchema, await ctx.readBody(req));
    // A machine code (scope machine:<id>) gives a machine its token: owner only. The store checks the machine is in the pack (400 otherwise).
    const caller = body.scope ? ctx.gates.ownerCaller(identity) : device;
    ctx.authLimits.deviceMutationLimit(caller.tokenId, ctx.now());
    if (body.scope) {
      const m = ctx.tokens.mintPairingCode({ scope: body.scope, mintedBy: caller.tokenId, ...(body.label ? { label: body.label } : {}) });
      console.log(`hubd: token ${caller.tokenId} minted a machine pairing code scope=${body.scope} expires ${m.expiresAt}`);
      return send(res, 200, m);
    }
    const out = ctx.tokens.mintPairingCode({ kind: "browser", mintedBy: caller.tokenId, ...(body.label ? { label: body.label } : {}) });
    console.log(`hubd: token ${caller.tokenId} minted a browser pairing code label=${auditLabel(body.label ?? "")} expires ${out.expiresAt}`);
    return send(res, 200, out);
  },
  hubIssueToken: async (ctx, { req, res, identity }) => {
    const caller = ctx.gates.ownerCaller(identity);
    const body = parseBody(IssueTokenRequestSchema, await ctx.readBody(req));
    const out = ctx.tokens.issue(body.scope, body.label ?? body.scope, caller.tokenId);
    console.log(`hubd: token ${caller.tokenId} issued ${out.tokenId} scope=${out.scope} label=${auditLabel(body.label ?? body.scope)}`);
    return send(res, 200, out);
  },
  hubGateToken: async (ctx, { res, params, identity }) => {
    ctx.gates.ownerCaller(identity);
    return send(res, 200, ctx.tokens.issueGate(params.id!));
  },
};

/** The auth route handlers, keyed by route name. */
export function createAuthRoutes(): Record<string, Handler> {
  return routes;
}
