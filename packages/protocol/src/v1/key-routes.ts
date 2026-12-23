/**
 * The route rows for provider keys (work-wolfpack-HCuz3CM): machine keys, the local `/v1/keys` rows and the pack-wide key-uses rows.
 * Split out of routes.ts, which spreads them back in; `r` is the route builder passed from there.
 */
import { z } from "zod";
import { MachineKeyAckBodySchema } from "../schema/pack/inventory.js";
import type { Def, V1HttpMethod, V1Route } from "./routes.js";

type RouteBuilder = (method: V1HttpMethod, path: string, d?: Def) => V1Route;
const Id = z.string().min(1);
const obj = <S extends z.ZodRawShape>(shape: S) => z.strictObject(shape);
const Ok = obj({ ok: z.literal(true) });

export const keyRoutes = (r: RouteBuilder): V1Route[] => [
  r("GET", "/v1/machines/:id/keys", {
    response: obj({ keys: z.array(obj({ name: Id, set: z.boolean() })), machineKey: obj({ publicKey: Id, fingerprint: Id, changed: z.boolean() }).optional() }),
    minimal: true,
    note: "`machineKey` is the machine's public key to seal a key to, its fingerprint, and `changed` (true until an owner acks a new key).",
  }),
  r("POST", "/v1/machines/:id/key/ack", { body: MachineKeyAckBodySchema, response: Ok }),

  // Local keys: only a wolfd started by `wolfpack up` (no hub) serves these; a hub-attached wolfd never does.
  r("GET", "/v1/keys", {
    response: obj({
      local: z.literal(true),
      keys: z.array(
        obj({
          slot: Id,
          provider: Id,
          name: z.string(),
          capabilities: z.array(z.string()),
          keyUrl: z.string(),
          hint: z.string(),
          set: z.boolean(),
          source: z.enum(["file", "env", "none"]),
          needed: z.boolean(),
          uses: z.record(z.string(), z.boolean()),
        }),
      ),
    }),
    minimal: true,
    note: "Never a key value or a mask. `needed` = the wolf's models use that provider.",
  }),
  r("PUT", "/v1/keys/:slot", {
    body: obj({ key: z.string().min(1).max(1000).optional(), uses: z.record(z.string(), z.boolean()).optional() }),
    response: z.union([
      obj({ ok: z.literal(true), slot: Id, set: z.literal(true) }),
      obj({ ok: z.literal(false), kind: z.enum(["rejected", "network", "unexpected"]), reason: z.string() }),
    ]),
    minimal: true,
    note: "Always 200 for a checked key: a rejected key is `ok: false`, not an error. At least one of `key` / `uses`; `uses` alone keeps the key, `key` alone keeps the uses. Loopback callers only; JSON only.",
  }),
  r("DELETE", "/v1/keys/:slot", {
    response: z.union([
      obj({ ok: z.literal(true), slot: Id, set: z.literal(false) }),
      obj({ ok: z.literal(false), kind: z.literal("env"), reason: z.string() }),
    ]),
    minimal: true,
    note: "An env-sourced key cannot be removed: `ok: false, kind: env`.",
  }),
  r("GET", "/v1/pack/key-uses", {
    response: obj({ uses: z.record(z.string(), z.record(z.string(), z.boolean())) }),
    minimal: true,
    note: 'The pack-wide "Use for" ticks per provider: `{ anthropic: { chat: false } }`. Absent = on.',
  }),
  r("PUT", "/v1/pack/key-uses", {
    body: obj({ provider: Id, uses: z.record(z.string(), z.boolean()) }),
    response: obj({ ok: z.literal(true), uses: z.record(z.string(), z.record(z.string(), z.boolean())), machines: z.record(z.string(), z.boolean()) }),
    minimal: true,
    note: "Owner. Stores the ticks for one provider (merged over what is set) and relays an unsealed key.uses command to each machine; `machines` says which accepted it (an offline one catches up on the next change).",
  }),
];
