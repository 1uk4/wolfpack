import { hubKeyUsesFile } from "../key-uses-file.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HubError } from "../errors.js";
import {
  CommandRequestSchema,
  ConsolePresenceBodySchema,
  ConsolePresenceIdSchema,
  type InventoryEntry,
  MachineKeyAckBodySchema,
  PackWolfSchema,
  PRESENCE_CONSOLE_BODY_MAX_BYTES,
} from "@wolfpack/protocol";
import { readKeyUses, writeKeyUses } from "@wolfpack/client/node";
import { CAPABILITIES, providerForSlot, usesOf } from "@wolfpack/client/runtime";
import { gradePackHealth } from "../../services/health/pack-health.js";
import { packBlocks } from "./connections.js";
import { noLocal, type PackReply } from "./pack-routes.js";
import { ifMatchOf } from "../../services/work/work-reads.js";
import { checkV1Body, parseBody, readJson, send, sendRevalidated, sendResult } from "../http.js";
import type { Handler } from "../router.js";

/** An instance row of a host that is not online is `stale` once it was last reported this long ago. */
const INSTANCE_STALE_MS = 10 * 60_000;

/** A pack reply: body plus `ETag`; a GET with a matching `If-None-Match` is 304, unless it carries `live` state the ETag (pack revision) does not cover. */
function sendPack(req: IncomingMessage, res: ServerResponse, r: PackReply, live = false): void {
  res.setHeader("ETag", `"${r.etag}"`);
  if (live) res.setHeader("Cache-Control", "no-store");
  const none = req.headers["if-none-match"];
  if (!live && req.method === "GET" && typeof none === "string" && none.split(",").some((t) => t.trim().replace(/^W\//, "").replace(/^"|"$/g, "") === r.etag)) {
    res.writeHead(304);
    return void res.end();
  }
  return send(res, r.status, r.body);
}

export const PACK_ROUTE_NAMES = [
  "hubGetPack",
  "hubPutPack",
  "hubPatchPack",
  "hubListMachines",
  "hubGetMachine",
  "hubCreateMachine",
  "hubDeleteMachine",
  "hubPatchMachine",
  "hubGetWolf",
  "hubCreateWolf",
  "hubPatchWolf",
  "hubDeleteWolf",
  "hubRetireWolf",
  "hubPresence",
  "registryListInstances",
  "hubPackHealth",
  "hubMachineKeys",
  "hubMachineKeysOf",
  "hubMachineKeyAck",
  "hubMachineCommand",
  "hubPutConsolePresence",
  "hubPutPresenceWatch",
  "hubGetLoadHistory",
  "hubDeletePresenceWatch",
  "hubGetKeyUses",
  "hubPutKeyUses",
] as const;
type Name = (typeof PACK_ROUTE_NAMES)[number];

const getPack: Handler = async (ctx, { req, res }) => {
  return sendPack(req, res, await ctx.packRoutes.get());
};

const putOrPatchPack: Handler = async (ctx, { req, res, identity, m }) => {
  ctx.gates.packWriter(req, identity);
  const body = (await ctx.readBody(req)) as Record<string, unknown> | null;
  const ifMatch = ifMatchOf(req.headers["if-match"]);
  const put = m.name === "hubPutPack";
  const blocks = async () => JSON.stringify(await packBlocks(ctx).catch(() => undefined));
  const before = put ? await blocks() : undefined;
  const out = put ? await ctx.packRoutes.put(body?.pack, ifMatch) : await ctx.packRoutes.patch(body?.patch, ifMatch);
  const patched = body?.patch as { serviceBlocks?: unknown } | undefined;
  // A whole pack that is saved for something else must not ask for a rejected unblock again.
  const saved = put ? (await blocks()) !== before : patched?.serviceBlocks !== undefined;
  if (out.status === 200 && saved) await ctx.connections.helpers.blocksSaved(() => packBlocks(ctx));
  return sendPack(req, res, out);
};

const listMachines: Handler = async (ctx, { req, res }) => {
  return sendPack(req, res, await ctx.packRoutes.listMachines(), true);
};

const getMachine: Handler = async (ctx, { req, res, params }) => {
  return sendPack(req, res, await ctx.packRoutes.getMachine(params.id!), true);
};

const createMachine: Handler = async (ctx, { req, res, identity }) => {
  ctx.gates.packWriter(req, identity);
  const machineBody = await ctx.readBody(req);
  checkV1Body("POST", "/v1/machines", machineBody);
  return sendPack(req, res, await ctx.packRoutes.createMachine(machineBody, ifMatchOf(req.headers["if-match"])));
};

const deleteMachine: Handler = async (ctx, { req, res, params, identity }) => {
  ctx.gates.packWriter(req, identity);
  const deleted = await ctx.packRoutes.deleteMachine(params.id!, ifMatchOf(req.headers["if-match"]));
  // A deleted machine stays deleted: its legacy (scope-less) host tokens are not covered by the scope sweep in ctx.registry.onChange and
  // would otherwise hello it back into the pack. Scope-less tokens of a machine never created stay accepted; only a delete revokes them.
  const gone = ctx.tokens.revokeWhere((t) => t.kind === "worker" && t.hostId === params.id);
  for (const tid of gone) ctx.fireRevoked(tid);
  return sendPack(req, res, deleted);
};

const patchMachine: Handler = async (ctx, { req, res, params, identity }) => {
  ctx.gates.packWriter(req, identity);
  return sendPack(req, res, await ctx.packRoutes.patchMachine(params.id!, await ctx.readBody(req), ifMatchOf(req.headers["if-match"])));
};

const getWolf: Handler = async (ctx, { req, res, params }) => {
  return sendPack(req, res, await ctx.packRoutes.getWolf(params.name!), true);
};

const createWolf: Handler = async (ctx, { req, res, identity }) => {
  ctx.gates.packWriter(req, identity);
  return sendPack(req, res, await ctx.packRoutes.createWolf(await ctx.readBody(req), ifMatchOf(req.headers["if-match"])));
};

const patchWolf: Handler = async (ctx, { req, res, params, identity }) => {
  ctx.gates.packWriter(req, identity);
  const patch = await ctx.readBody(req);
  // The body is judged before the If-Match precondition (docs/architecture/contract.md). The v1 body is a merge patch (null removes a key), so only its keys are checked here: an unknown one is 400.
  if (patch && typeof patch === "object" && !Array.isArray(patch)) {
    noLocal(patch as Record<string, unknown>); // keeps the older, clearer refusal for a machine-local field
    const unknown = Object.keys(patch).filter((k) => !Object.hasOwn(PackWolfSchema.shape, k) && k !== "name");
    if (unknown.length) throw new HubError("invalid_request", `unknown wolf field: ${unknown.map((k) => JSON.stringify(k.slice(0, 40))).join(", ")}`);
  }
  return sendPack(req, res, await ctx.packRoutes.patchWolf(params.name!, patch, ifMatchOf(req.headers["if-match"])));
};

const deleteWolf: Handler = async (ctx, { req, res, params, identity }) => {
  ctx.gates.packWriter(req, identity);
  return sendPack(req, res, await ctx.packRoutes.deleteWolf(params.name!, ifMatchOf(req.headers["if-match"])));
};

const retireWolf: Handler = async (ctx, { req, res, params, identity }) => {
  const by = ctx.gates.packWriter(req, identity).id;
  // An empty body (no Content-Length, 0, or an empty chunked body) reads as {}: readBody does that for any empty text.
  const retireBody = await ctx.readBody(req);
  checkV1Body("POST", "/v1/wolves/:name/retire", retireBody);
  return sendPack(req, res, await ctx.packRoutes.retireWolf(params.name!, retireBody, ifMatchOf(req.headers["if-match"]), by));
};

const presence: Handler = async (ctx, { req, res, identity }) => {
  // Scope is checked once in dispatch (scope-policy ROUTE_SCOPES): presence is pack-wide for every paired scope.
  const snap = ctx.machinePresence.snapshot(ctx.health!.self());
  // A worker token may not learn which work item a thread is bound to unless the item's workspace is one its host subscribes to (the id names its domain).
  const readable = identity ? ctx.readableDomains(identity) : undefined;
  const answer = (body: unknown) => sendRevalidated(req, res, { "Content-Type": "application/json" }, JSON.stringify(body));
  if (!readable) return answer(snap);
  const visible = (task: string): boolean => [...readable].some((d) => task.startsWith(`work-${d}-`));
  const names = ({ updateState: u, ...e }: InventoryEntry): InventoryEntry =>
    u ? { ...e, updateState: { ...u, ...(u.waitingOn ? { waitingOn: u.waitingOn.map((w) => ({ wolf: w.wolf })) } : {}) } } : e;
  return answer({
    ...snap,
    machines: snap.machines.map((m) => ({ ...m, entries: m.entries.map(names) })),
    wolves: snap.wolves.map((w) => ({ ...w, threads: w.threads.map(({ task, ...t }) => (task && visible(task) ? { ...t, task } : t)) })),
  });
};

const listInstances: Handler = async (ctx, { res, identity }) => {
  // Rows carry absolute checkout paths. A non-public route always has an identity (no token is 401 before this point), so `identity`
  // is never undefined here; if that ever changed, the answer must be empty, never everything. Owner, device and console tokens see all;
  // a wolf or machine token only the rows whose KB `domain` it may read (the workspace name is chosen by the host, so it proves nothing).
  const readable = identity ? ctx.readableDomains(identity) : new Set<string>();
  const now = Date.now();
  return send(res, 200, {
    instances: ctx.registry
      .instances()
      .filter((i) => !readable || (i.domain !== undefined && readable.has(i.domain)))
      .map((i) => {
        const presence = ctx.link.presence(i.host);
        return { ...i, presence, ...(presence !== "online" && now - Date.parse(i.seenAt) > INSTANCE_STALE_MS ? { stale: true } : {}) };
      }),
  });
};

const packHealth: Handler = async (ctx, { res }) => {
  // Cheap and async-free: grades the in-memory presence snapshot; no probe, no disk (hubd runs on one CPU under a watchdog).
  return send(res, 200, gradePackHealth(ctx.machinePresence.snapshot(ctx.health!.self()), ctx.now()));
};

const machineKeys: Handler = async (ctx, { res, identity }) => {
  ctx.gates.deviceCaller(identity);
  return send(res, 200, { keys: ctx.machineKeys.all() });
};

const machineKeysOf: Handler = async (ctx, { res, params, identity }) => {
  ctx.gates.deviceCaller(identity);
  const k = ctx.machineKeys.get(params.id!);
  if (!k) throw new HubError("not_found", `no key for machine ${params.id!.slice(0, 64)}`);
  // The hub only knows the machine's hello public key, so the one named slot is the fixed "pubkey" (the key to seal to); real key slots (anthropic, deepgram, ...) are the machine's own and come through key.* commands.
  return send(res, 200, { keys: [{ name: "pubkey", set: true }], machineKey: { publicKey: k.pubkey, fingerprint: k.fingerprint, changed: k.changed } });
};

const machineKeyAck: Handler = async (ctx, { req, res, params, identity }) => {
  const caller = ctx.gates.ownerCaller(identity);
  const body = parseBody(MachineKeyAckBodySchema, await readJson(req, { maxBytes: 1024, timeoutMs: ctx.bodyTimeoutMs ?? 10_000 }));
  const acked = ctx.machineKeys.ack(params.id!, body.fingerprint);
  if (acked === "unknown") throw new HubError("not_found", "no key recorded for this machine");
  if (acked === "mismatch") throw new HubError("conflict", "that is not this machine's current key fingerprint; reload and check it again");
  // Audit trail: host, fingerprint and token id only, never key material.
  console.error(`hubd: machine key accepted host=${params.id} fingerprint=${body.fingerprint} token=${caller.tokenId}`);
  return send(res, 200, { ok: true });
};

const machineCommand: Handler = async (ctx, { req, res, params, identity }) => {
  // Console/browser tokens only; the token was verified against tokens.json on this request (a revoked device is 401 above). Body (sealed key bytes) is never logged or stored.
  ctx.gates.ownerCaller(identity); // sealed key.set and restarts: an owner device, like key ack
  const body = parseBody(CommandRequestSchema, await readJson(req, { maxBytes: 128 * 1024, timeoutMs: ctx.bodyTimeoutMs ?? 10_000 }));
  // Wolf messages reach a machine only from the hub's own delivery: stored, and approved by the owner.
  if (body.kind.startsWith("message.")) throw new HubError("invalid_request", `${body.kind} is sent by the hub only; post to /v1/messages`);
  // `wolf.send` submits text as the owner: only a send key may cause it.
  if (body.kind === "wolf.send") throw new HubError("invalid_request", "wolf.send is sent by the hub only; use POST /v1/send");
  const out = await ctx.commandHub.run(params.id!, body);
  // The machine started an update: tell consoles to re-read (workerd has no event channel of its own; the hub knows when the answer comes back).
  if (out.status === 200 && (out.body as { ok?: boolean }).ok === true && body.kind === "update.run")
    ctx.bus.emitV1("update.state-changed", { state: "started" }, { kind: "system", id: "hub" });
  return sendResult(res, out.status, out.body);
};

const putConsolePresence: Handler = async (ctx, { req, res, params, identity }) => {
  // A heartbeat, not a ledger event: no actor, no ledger. Console/browser tokens only; the row is bound to the token.
  const caller = ctx.gates.deviceCaller(identity);
  const consoleId = parseBody(ConsolePresenceIdSchema, params.id);
  const body = parseBody(ConsolePresenceBodySchema, await readJson(req, { maxBytes: PRESENCE_CONSOLE_BODY_MAX_BYTES, timeoutMs: ctx.bodyTimeoutMs ?? 10_000 }));
  const r = ctx.machinePresence.setConsole(caller.tokenId, consoleId, body);
  if (r === "invalid") throw new HubError("invalid_request", "machine is not a valid machine name");
  if (r === "forbidden") throw new HubError("forbidden", "this console entry belongs to another token");
  if (r === "full") throw new HubError("busy", "too many console entries");
  return send(res, 200, { ok: true });
};

const LOAD_HISTORY_WAIT_MS = 1500;

/** Live-load watch lease, one per tab: key = token id + ":" + the optional `x-wolfpack-watch-id` header (1-64 of [A-Za-z0-9_-], else "default"). */
const watchKey = (identity: Parameters<Handler>[1]["identity"], ctx: Parameters<Handler>[0], req: Parameters<Handler>[1]["req"]) => {
  const h = req.headers["x-wolfpack-watch-id"];
  const id = typeof h === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(h) ? h : "default";
  return `${ctx.gates.deviceCaller(identity).tokenId}:${id}`;
};
const putPresenceWatch: Handler = async (ctx, { req, res, identity }) => {
  if (!ctx.watchLeases.renew(watchKey(identity, ctx, req))) throw new HubError("busy", "too many watchers");
  res.writeHead(204).end();
};
const deletePresenceWatch: Handler = async (ctx, { req, res, identity }) => {
  ctx.watchLeases.release(watchKey(identity, ctx, req));
  res.writeHead(204).end();
};

const getLoadHistory: Handler = async (ctx, { res, identity }) => {
  ctx.gates.deviceCaller(identity);
  return send(res, 200, await ctx.loadHistory.read(LOAD_HISTORY_WAIT_MS));
};

const getKeyUses: Handler = async (ctx, { res, identity }) => {
  ctx.gates.deviceCaller(identity);
  return send(res, 200, { uses: readKeyUses(hubKeyUsesFile(ctx.opts.dataDir)) });
};

const putKeyUses: Handler = async (ctx, { req, res, identity }) => {
  ctx.gates.ownerCaller(identity);
  const body = (await ctx.readBody(req)) as { provider?: unknown; uses?: unknown } | null;
  const provider = PROVIDERS_BY_ID(body?.provider);
  const u = body?.uses as Record<string, unknown> | undefined;
  if (!provider || !u || typeof u !== "object" || Array.isArray(u)) throw new HubError("invalid_request", "body must be { provider, uses }");
  const uses: Record<string, boolean> = {};
  for (const [cap, v] of Object.entries(u)) {
    if (!(CAPABILITIES as readonly string[]).includes(cap) || typeof v !== "boolean" || !(provider.capabilities as readonly string[]).includes(cap))
      throw new HubError("invalid_request", `uses: ${JSON.stringify(cap.slice(0, 20))} is not a use of ${provider.name}`);
    uses[cap] = v;
  }
  const file = hubKeyUsesFile(ctx.opts.dataDir);
  const all = readKeyUses(file);
  all[provider.id] = { ...usesOf(all, provider.id), ...uses };
  writeKeyUses(file, all);
  // Relay the provider's full ticks (not the delta) so a machine that missed one change still converges.
  const machines: Record<string, boolean> = {};
  const listed = (await ctx.packRoutes.listMachines()).body.machines as { name: string }[];
  await Promise.all(
    listed.map(async (m) => {
      try {
        const out = await ctx.commandHub.run(m.name, { kind: "key.uses", args: { provider: provider.id, uses: all[provider.id]! as Record<string, boolean> } });
        machines[m.name] = out.status === 200 && (out.body as { ok?: boolean }).ok === true;
      } catch {
        machines[m.name] = false;
      }
    }),
  );
  return send(res, 200, { ok: true, uses: all, machines });
};

function PROVIDERS_BY_ID(id: unknown) {
  return typeof id === "string" ? providerForSlot(id) : undefined;
}

export function createHubPackRoutes(): Record<Name, Handler> {
  return {
    hubGetPack: getPack,
    hubPutPack: putOrPatchPack,
    hubPatchPack: putOrPatchPack,
    hubListMachines: listMachines,
    hubGetMachine: getMachine,
    hubCreateMachine: createMachine,
    hubDeleteMachine: deleteMachine,
    hubPatchMachine: patchMachine,
    hubGetWolf: getWolf,
    hubCreateWolf: createWolf,
    hubPatchWolf: patchWolf,
    hubDeleteWolf: deleteWolf,
    hubRetireWolf: retireWolf,
    hubPresence: presence,
    registryListInstances: listInstances,
    hubPackHealth: packHealth,
    hubMachineKeys: machineKeys,
    hubMachineKeysOf: machineKeysOf,
    hubMachineKeyAck: machineKeyAck,
    hubMachineCommand: machineCommand,
    hubPutConsolePresence: putConsolePresence,
    hubPutPresenceWatch: putPresenceWatch,
    hubDeletePresenceWatch: deletePresenceWatch,
    hubGetLoadHistory: getLoadHistory,
    hubGetKeyUses: getKeyUses,
    hubPutKeyUses: putKeyUses,
  };
}
