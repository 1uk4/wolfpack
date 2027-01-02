import { googleClientSealContext, keyFingerprint, seal } from "@wolfpack/client/runtime";
import {
  AckConnectionChangeBodySchema,
  ClaimToolAskBodySchema,
  FileToolAskBodySchema,
  ToolAskResultBodySchema,
  ConnectionIdSchema,
  ConnectionRulesQuerySchema,
  ConnectionStatusBodySchema,
  CreateConnectionBodySchema,
  FinishSignInBodySchema,
  PageQuerySchema,
  PublishCatalogueBodySchema,
  PutToolRulesBodySchema,
  ReplaceConnectionKeyBodySchema,
  StartSignInBodySchema,
  WolfConnectionKeySchema,
  type ServiceBlock,
  type SignInChange,
  type ConnectionChange,
} from "@wolfpack/protocol";
import type { GoogleClientStore } from "../../services/connections/google-client-store.js";
import { readPack } from "../../ports/pack-file.js";
import { writeActor } from "../actor.js";
import type { HubCtx } from "../context.js";
import { HubError } from "../errors.js";
import { parseBody, send, WORK_BODY_LIMIT } from "../http.js";
import type { Handler, RouteArgs } from "../router.js";

export const CONNECTION_ROUTE_NAMES = [
  "hubListConnections",
  "hubCreateConnection",
  "hubGetConnection",
  "hubReplaceConnectionKey",
  "hubStartConnectionSignIn",
  "hubFinishConnectionSignIn",
  "hubSignOutConnection",
  "hubDeleteConnection",
  "hubPutConnectionRules",
  "hubPutConnectionKey",
  "hubListConnectionChanges",
  "hubAckConnectionChange",
  "hubPutConnectionStatus",
  "hubPutConnectionCatalogue",
  "hubConnectionRules",
  "hubFileToolAsk",
  "hubListToolAsks",
  "hubClaimToolAsk",
  "hubToolAskResult",
] as const;
type Name = (typeof CONNECTION_ROUTE_NAMES)[number];

function knownWolf(ctx: HubCtx, name: string): string {
  const wolves = ctx.registry.list("wolves") as { name: string; status?: string }[];
  if (!wolves.some((w) => w.name === name && w.status === "active")) throw new HubError("not_found", "no such wolf");
  return name;
}
const ownerDevice = (ctx: HubCtx, { identity }: RouteArgs) => ctx.gates.ownerCaller(identity).tokenId;
function ownerFor(ctx: HubCtx, { identity, params }: RouteArgs): string {
  ctx.gates.ownerCaller(identity);
  return knownWolf(ctx, params.name!);
}
function wolfFor(ctx: HubCtx, { req, identity, params }: RouteArgs): string {
  if (identity?.kind !== "worker" || ctx.gates.wolfActorFor(writeActor(req), params.name).id !== params.name)
    throw new HubError("forbidden", "only that wolf's own token can do this");
  return knownWolf(ctx, params.name!);
}
const connectionId = (params: Record<string, string>) => parseBody(ConnectionIdSchema, params.id);

export async function packBlocks(ctx: HubCtx): Promise<ServiceBlock[]> {
  const pack = await readPack(ctx.dataDir).catch(() => undefined);
  if (!pack) throw new HubError("engine_error", "pack.yaml cannot be read, so the service blocks are unknown");
  return pack.serviceBlocks ?? [];
}

type Allowed = (ctx: HubCtx, args: RouteArgs) => string;

async function received<T, U = T>(
  ctx: HubCtx,
  args: RouteArgs,
  allowed: Allowed,
  schema: Parameters<typeof parseBody<T>>[0],
  prepare: (body: T) => U | Promise<U> = (body) => body as unknown as U,
): Promise<{ wolf: string; b: U }> {
  allowed(ctx, args);
  const b = await prepare(parseBody(schema, await ctx.readBody(args.req)));
  return { wolf: allowed(ctx, args), b };
}
const OK = { ok: true };
const asksForGoogle = (a: RouteArgs) => a.url.searchParams.get("google") === "1";

async function withGoogleClient(ctx: HubCtx, store: GoogleClientStore, wolf: string, changes: (ConnectionChange | SignInChange)[]) {
  const publicKey = ctx.connections.list(wolf).wolfKey?.publicKey;
  return Promise.all(
    changes.map(async (change) => {
      if (change.kind !== "sign_in_start" || change.service !== "google" || !publicKey) return change;
      let client: ReturnType<GoogleClientStore["withSecret"]>;
      try {
        client = store.withSecret();
      } catch {
        return change;
      }
      if (!client) return change;
      const { changeId, connectionId, url } = change;
      const key = JSON.stringify({ id: client.clientId, secret: client.clientSecret });
      return { ...change, client: await seal(publicKey, { ...googleClientSealContext({ wolf, changeId, connectionId, url }), key, issuedAt: ctx.now() }) };
    }),
  );
}

export const createHubConnectionRoutes = (google: GoogleClientStore): Record<Name, Handler> => ({
  hubListConnections: (ctx, a) => send(a.res, 200, ctx.connections.list(ownerFor(ctx, a))),
  hubCreateConnection: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, ownerFor, CreateConnectionBodySchema);
    send(a.res, 200, { connection: ctx.connections.create(wolf, b, ownerDevice(ctx, a)) });
  },
  hubGetConnection: async (ctx, a) => {
    const wolf = ownerFor(ctx, a);
    const page = parseBody(PageQuerySchema, Object.fromEntries(a.url.searchParams));
    send(a.res, 200, ctx.connections.detail(wolf, connectionId(a.params), await packBlocks(ctx), page));
  },
  hubReplaceConnectionKey: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, ownerFor, ReplaceConnectionKeyBodySchema);
    send(a.res, 200, { connection: ctx.connections.replaceKey(wolf, connectionId(a.params), b, ownerDevice(ctx, a)) });
  },
  hubStartConnectionSignIn: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, ownerFor, StartSignInBodySchema);
    send(a.res, 200, { connection: ctx.connections.startSignIn(wolf, connectionId(a.params), b) });
  },
  hubFinishConnectionSignIn: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, ownerFor, FinishSignInBodySchema);
    send(a.res, 200, { connection: ctx.connections.finishSignIn(wolf, connectionId(a.params), b) });
  },
  hubSignOutConnection: (ctx, a) => {
    const wolf = ownerFor(ctx, a);
    send(a.res, 200, { connection: ctx.connections.signOut(wolf, connectionId(a.params)) });
  },
  hubDeleteConnection: (ctx, a) => {
    const wolf = ownerFor(ctx, a);
    const revokeAll = a.url.searchParams.get("revokeAll") === "1";
    send(a.res, 200, { connection: ctx.connections.disconnect(wolf, connectionId(a.params), { revokeAll, deviceId: ownerDevice(ctx, a) }) });
  },
  hubPutConnectionRules: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, ownerFor, PutToolRulesBodySchema);
    ctx.connections.putRules(wolf, connectionId(a.params), b.rules, ownerDevice(ctx, a));
    send(a.res, 200, OK);
  },
  hubPutConnectionKey: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, wolfFor, WolfConnectionKeySchema.pick({ publicKey: true }), async ({ publicKey }) => ({
      publicKey,
      fingerprint: await keyFingerprint(publicKey),
    }));
    ctx.connections.registerKey(wolf, b.publicKey, b.fingerprint);
    send(a.res, 200, { fingerprint: b.fingerprint });
  },
  hubListConnectionChanges: async (ctx, a) => {
    const wolf = wolfFor(ctx, a);
    const changes = await withGoogleClient(ctx, google, wolf, ctx.connections.changes(wolf, { google: asksForGoogle(a) }));
    wolfFor(ctx, a);
    a.res.setHeader("Cache-Control", "no-store");
    send(a.res, 200, { changes });
  },
  hubAckConnectionChange: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, wolfFor, AckConnectionChangeBodySchema);
    ctx.connections.ack(wolf, a.params.changeId!, b);
    send(a.res, 200, OK);
  },
  hubPutConnectionStatus: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, wolfFor, ConnectionStatusBodySchema);
    ctx.connections.setStatus(wolf, connectionId(a.params), b);
    send(a.res, 200, OK);
  },
  hubPutConnectionCatalogue: async (ctx, a) => {
    wolfFor(ctx, a);
    if (Number(a.req.headers["content-length"]) > WORK_BODY_LIMIT) {
      a.req.resume();
      throw new HubError("too_large", `the tool list is over ${WORK_BODY_LIMIT} bytes`);
    }
    const { wolf, b } = await received(ctx, a, wolfFor, PublishCatalogueBodySchema);
    ctx.connections.publish(wolf, connectionId(a.params), b);
    send(a.res, 200, OK);
  },
  hubConnectionRules: async (ctx, a) => {
    const wolf = wolfFor(ctx, a);
    const blocks = await packBlocks(ctx);
    const { include, google } = parseBody(ConnectionRulesQuerySchema, Object.fromEntries(a.url.searchParams));
    send(a.res, 200, { connections: ctx.connections.rules(wolf, include === "ask", { google: google === "1" }), blocks });
  },
  hubFileToolAsk: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, wolfFor, FileToolAskBodySchema);
    const blocks = await packBlocks(ctx);
    send(a.res, 200, { ask: ctx.connections.asks.file(wolf, b, blocks) });
  },
  hubListToolAsks: async (ctx, a) => {
    const wolf = wolfFor(ctx, a);
    const blocks = await packBlocks(ctx);
    send(a.res, 200, { asks: ctx.connections.asks.list(wolf, blocks) });
  },
  hubClaimToolAsk: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, wolfFor, ClaimToolAskBodySchema);
    const blocks = await packBlocks(ctx);
    send(a.res, 200, { ask: ctx.connections.asks.claim(wolf, a.params.id!, b, blocks) });
  },
  hubToolAskResult: async (ctx, a) => {
    const { wolf, b } = await received(ctx, a, wolfFor, ToolAskResultBodySchema);
    send(a.res, 200, { ask: ctx.connections.asks.result(wolf, a.params.id!, b) });
  },
});
