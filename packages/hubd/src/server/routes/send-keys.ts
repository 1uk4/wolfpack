/**
 * Send keys (work-wolfpack-ojSjYN3). `POST /v1/send` is `public` to dispatch, so it takes no login and makes no identity: the send key,
 * checked here, is all that opens it. The three management routes are the owner's.
 */
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { CreateSendKeyBodySchema, PageQuerySchema, SendBodySchema, type SendKey } from "@wolfpack/protocol";
import { HubError } from "../errors.js";
import { parseBody, readJson, send } from "../http.js";
import type { Handler } from "../router.js";
import type { StoredSendKey } from "../../services/send-keys/send-key-store.js";

export const SEND_KEY_ROUTE_NAMES = ["hubSend", "hubListSendKeys", "hubCreateSendKey", "hubDeleteSendKey"] as const;
type Name = (typeof SEND_KEY_ROUTE_NAMES)[number];

/** 32,000 characters, each at most 6 bytes as a JSON `\uXXXX` escape, plus the id and braces. */
const SEND_BODY_LIMIT = 200_000;
export const SENDS_PER_MIN = 30;
export const SEND_FAILS_PER_MIN = 10;
const MAX_KEYS = 100;

/** At most `max` hits per name in any minute; false = over. Only counted hits are stored, and the map is capped. */
function perMinute(max: number) {
  const hits = new Map<string, number[]>();
  return (name: string, now: number): boolean => {
    const cur = (hits.get(name) ?? []).filter((t) => now - t < 60_000);
    const ok = cur.length < max;
    if (ok) cur.push(now);
    hits.delete(name);
    hits.set(name, cur);
    if (hits.size > 10_000) hits.delete(hits.keys().next().value!);
    return ok;
  };
}

const bearerOf = (req: IncomingMessage): string => /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";

export function createHubSendKeyRoutes(): Record<Name, Handler> {
  const sends = perMinute(SENDS_PER_MIN);
  // Keyed by the socket peer (a reverse proxy makes that one address for everyone), so it is asked only after the key has failed.
  const failures = perMinute(SEND_FAILS_PER_MIN);
  return {
    hubSend: async (ctx, { req, res }) => {
      const check = (): StoredSendKey => {
        const found = ctx.sendKeys.verify(bearerOf(req));
        if (found) return found;
        if (!failures(req.socket.remoteAddress ?? "", ctx.now())) throw new HubError("rate_limited", "too many failed attempts; retry in a minute");
        throw new HubError("unauthenticated", "missing or invalid send key");
      };
      try {
        const key = check();
        if (!sends(key.id, ctx.now())) throw new HubError("rate_limited", "too many messages; retry in a minute");
        if (Number(req.headers["content-length"]) > SEND_BODY_LIMIT) {
          req.resume();
          throw new HubError("too_large", `the request body is over ${SEND_BODY_LIMIT} bytes`);
        }
        const raw = await readJson(req, { maxBytes: SEND_BODY_LIMIT, timeoutMs: ctx.bodyTimeoutMs ?? 10_000 });
        const body = SendBodySchema.safeParse(raw);
        // Not the schema's own message: it repeats the sender's field names.
        if (!body.success) throw new HubError("invalid_request", "the body must be {id, text}");
        check(); // switched off while the body was arriving
        ctx.sendKeys.touch(key.id);
        // Hashed: the two joined can exceed the id limit, and two keys must not collide.
        const requestId = createHash("sha256").update(`${key.id}\n${body.data.id}`).digest("hex");
        return send(res, 200, await ctx.sendDelivery.submit(key.id, { wolf: key.wolf, requestId, text: body.data.text }));
      } catch (e) {
        if (e instanceof HubError) throw e;
        // The thrown value may quote the request: log its code only.
        console.error(`hubd: a send failed (${(e as NodeJS.ErrnoException).code ?? "error"})`);
        throw new HubError("engine_error", "internal hub error");
      }
    },
    hubListSendKeys: async (ctx, { res, url, identity }) => {
      ctx.gates.ownerCaller(identity);
      const { limit, cursor } = parseBody(PageQuerySchema, Object.fromEntries(url.searchParams));
      const all = ctx.sendKeys.list();
      const from = cursor === undefined ? 0 : all.findIndex((k) => k.id === cursor) + 1;
      const page = all.slice(from, from + limit);
      const items: SendKey[] = page.map(({ hash: _hash, ...k }) => ({ ...k, waiting: ctx.sendDelivery.waiting(k.id) }));
      return send(res, 200, { items, next: from + limit < all.length ? page.at(-1)!.id : null });
    },
    hubCreateSendKey: async (ctx, { req, res, identity }) => {
      ctx.gates.ownerCaller(identity);
      const { wolf, label } = parseBody(CreateSendKeyBodySchema, await ctx.readBody(req));
      const wolves = ctx.registry.list("wolves") as { name: string; status?: string }[];
      if (!wolves.some((w) => w.name === wolf && w.status !== "retired")) throw new HubError("not_found", `unknown wolf ${wolf}`);
      if (ctx.sendKeys.list().length >= MAX_KEYS) throw new HubError("conflict", `there are already ${MAX_KEYS} send keys; switch one off first`);
      const { record, key } = ctx.sendKeys.create(wolf, label);
      const { hash: _hash, ...shown } = record;
      return send(res, 200, { ...shown, lastUsedAt: null, waiting: 0, key });
    },
    hubDeleteSendKey: async (ctx, { res, params, identity }) => {
      ctx.gates.ownerCaller(identity);
      if (!ctx.sendKeys.removeWhere((k) => k.id === params.id)) throw new HubError("not_found", "no such send key");
      ctx.sendDelivery.prune(); // its waiting messages go with it
      return send(res, 200, { ok: true });
    },
  };
}
