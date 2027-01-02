import type { IncomingMessage } from "node:http";
import {
  HELPER_CATALOGUE_MAX_BYTES,
  HelperAckBodySchema,
  HelperAskBodySchema,
  HelperCatalogueBodySchema,
  HelperEnrolBodySchema,
  HelperStatusBodySchema,
} from "@wolfpack/protocol/helper-link";
import { readHelperKey } from "../adapters/helper-key.js";
import type { HelperRecord } from "../services/helpers/helper-store.js";
import { PAIR_FAILS_PER_MIN } from "./auth-limits.js";
import type { HubCtx } from "./context.js";
import { HubError } from "./errors.js";
import { readJson, send, WORK_BODY_LIMIT } from "./http.js";
import type { Handler, RouteArgs } from "./router.js";
import { packBlocks } from "./routes/connections.js";

export const HELPER_ROUTE_NAMES = ["hubEnrolHelper", "hubHelperChanges", "hubHelperAck", "hubHelperStatus", "hubHelperCatalogue", "hubHelperAsk"] as const;
type Name = (typeof HELPER_ROUTE_NAMES)[number];

const ENROL_BODY_LIMIT = 64 * 1024;
const ACK_BODY_LIMIT = 4 * 1024;
const ASK_BODY_LIMIT = 128 * 1024;

async function body<T>(ctx: HubCtx, req: IncomingMessage, schema: { safeParse(v: unknown): { success: boolean; data?: T } }, maxBytes: number): Promise<T> {
  const raw = await readJson(req, { maxBytes, timeoutMs: ctx.bodyTimeoutMs ?? 10_000 });
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new HubError("invalid_request", "the body is not what this route takes");
  return parsed.data as T;
}

function helperFor(ctx: HubCtx, { req }: RouteArgs): HelperRecord {
  const header = req.headers.authorization ?? "";
  const found = /^bearer /i.test(header) ? ctx.helpers.authenticate(header.slice(7).trim()) : undefined;
  // A good token is never held back: every caller can share one address behind a proxy.
  if (found) {
    if (found.unheard) ctx.connections.helpers.firstCall(found);
    return found;
  }
  const from = `helper-token ${req.socket.remoteAddress ?? "?"}`;
  if (ctx.authLimits.pairFailureCount(from, ctx.now()) >= PAIR_FAILS_PER_MIN) throw new HubError("rate_limited", "too many failed attempts; retry in a minute");
  ctx.authLimits.recordPairFailure(from, ctx.now());
  throw new HubError("unauthenticated", "missing or invalid helper token");
}
async function received<T>(ctx: HubCtx, args: RouteArgs, schema: Parameters<typeof body<T>>[2], maxBytes: number): Promise<{ record: HelperRecord; b: T }> {
  helperFor(ctx, args);
  const b = await body(ctx, args.req, schema, maxBytes);
  return { record: helperFor(ctx, args), b };
}
const OK = { ok: true };

export const createHubHelperRoutes = (): Record<Name, Handler> => ({
  hubEnrolHelper: async (ctx, { req, res }) => {
    const from = `helper ${req.socket.remoteAddress ?? "?"}`;
    if (ctx.authLimits.pairFailureCount(from, ctx.now()) >= PAIR_FAILS_PER_MIN)
      throw new HubError("rate_limited", "too many failed attempts; retry in a minute");
    const refuse = () => {
      ctx.authLimits.recordPairFailure(from, ctx.now());
      return new HubError("unauthenticated", "that code does not work; make a new one on the hub");
    };
    const b = await body(ctx, req, HelperEnrolBodySchema, ENROL_BODY_LIMIT);
    const key = readHelperKey(ctx.dataDir);
    if (!key || !ctx.helpers.useCode(b.code, b.hostId)) throw refuse();
    const broken = ctx.helpers.unreadableInForce();
    if (broken) {
      console.error(`hubd: no enrolment while the record of helper ${broken} cannot be read; run: hubd helper revoke ${broken}`);
      throw new HubError("conflict", `the record of helper ${broken} cannot be read; run: hubd helper revoke ${broken}`);
    }
    const made = await ctx.helpers.enrol(b, key.fingerprint);
    if (!made) throw refuse();
    console.log(
      `hubd: helper ${b.helperId} enrolled for host ${b.hostId}${made.replaced.length ? `, to replace ${made.replaced.join(", ")} at its first call` : ""}`,
    );
    // The code is used up: a failure here must not lose the token. The next fetch reads the blocks again.
    await ctx.connections.helpers
      .blocksSaved(() => packBlocks(ctx), b.helperId)
      .catch(() => console.error(`hubd: the blocks could not be stored for helper ${b.helperId}`));
    send(res, 200, { hubKey: key.publicKeyPem, sealedToken: made.sealedToken });
  },
  hubHelperChanges: async (ctx, a) => {
    helperFor(ctx, a);
    const blocks = await packBlocks(ctx).catch(() => void console.error("hubd: pack.yaml cannot be read; the helper gets no new block list"));
    // Read again after the await: an answer may have changed the record meanwhile.
    const out = ctx.connections.helpers.changes(helperFor(ctx, a), blocks);
    a.res.setHeader("Cache-Control", "no-store");
    send(a.res, 200, out);
  },
  hubHelperAck: async (ctx, a) => {
    const { record, b } = await received(ctx, a, HelperAckBodySchema, ACK_BODY_LIMIT);
    ctx.connections.helpers.ack(record, b);
    send(a.res, 200, OK);
  },
  hubHelperStatus: async (ctx, a) => {
    const { record, b } = await received(ctx, a, HelperStatusBodySchema, WORK_BODY_LIMIT);
    ctx.connections.helpers.status(record, b);
    send(a.res, 200, OK);
  },
  hubHelperCatalogue: async (ctx, a) => {
    const { record, b } = await received(ctx, a, HelperCatalogueBodySchema, HELPER_CATALOGUE_MAX_BYTES);
    ctx.connections.helpers.catalogue(record, b);
    send(a.res, 200, OK);
  },
  hubHelperAsk: async (ctx, a) => {
    const { b } = await received(ctx, a, HelperAskBodySchema, ASK_BODY_LIMIT);
    const blocks = await packBlocks(ctx).catch(() => undefined);
    ctx.connections.helpers.ask(helperFor(ctx, a), b, blocks);
    send(a.res, 200, OK);
  },
});
