/**
 * The rows for services with a key (work-wolfpack-28qdgue); routes.ts spreads them in. All answered by the hub.
 * "Owner" rows take an owner console or browser token; "Wolf actor" rows take the token of that wolf or of its machine.
 */
import {
  AckConnectionChangeBodySchema,
  ConnectionDetailResponseSchema,
  ConnectionResponseSchema,
  ConnectionRulesQuerySchema,
  ConnectionRulesResponseSchema,
  ConnectionStatusBodySchema,
  CreateConnectionBodySchema,
  FinishSignInBodySchema,
  ListConnectionChangesResponseSchema,
  ListConnectionsResponseSchema,
  PublishCatalogueBodySchema,
  PutToolRulesBodySchema,
  ReplaceConnectionKeyBodySchema,
  StartSignInBodySchema,
  WolfKeyFingerprintSchema,
  WolfPublicKeySchema,
} from "../schema/connections/connections.js";
import {
  HelperAckBodySchema,
  HelperAskBodySchema,
  HelperCatalogueBodySchema,
  HelperDeliveryResponseSchema,
  HelperEnrolBodySchema,
  HelperEnrolResponseSchema,
  HelperStatusBodySchema,
} from "../schema/connections/helper-link.js";
import { GoogleClientStatusSchema, PutGoogleClientBodySchema } from "../schema/connections/google-client.js";
import {
  ClaimToolAskBodySchema,
  FileToolAskBodySchema,
  ListToolAsksResponseSchema,
  ToolAskResponseSchema,
  ToolAskResultBodySchema,
} from "../schema/connections/tool-asks.js";
import { z } from "zod";
import { PageQuerySchema } from "./pagination.js";
import type { Def, V1HttpMethod, V1Route } from "./routes.js";

type RouteBuilder = (method: V1HttpMethod, path: string, d?: Def) => V1Route;

const ok = z.strictObject({ ok: z.literal(true) });

export const connectionRoutes = (r: RouteBuilder): V1Route[] => [
  r("GET", "/v1/wolves/:name/connections", { response: ListConnectionsResponseSchema, note: "Owner." }),
  r("POST", "/v1/wolves/:name/connections", {
    body: CreateConnectionBodySchema,
    response: ConnectionResponseSchema,
    extra: ["conflict"],
    note: "Owner. 409: the id or change id is used, or the fingerprint is not the wolf's current key.",
  }),
  r("GET", "/v1/wolves/:name/connections/:id", {
    query: PageQuerySchema,
    response: ConnectionDetailResponseSchema,
    note: "Owner. The connection and one page of its tools with their effective status.",
  }),
  r("PUT", "/v1/wolves/:name/connections/:id/key", {
    body: ReplaceConnectionKeyBodySchema,
    response: ConnectionResponseSchema,
    extra: ["conflict"],
    note: "Owner. 409 as for create, or while disconnecting. The old key stays until the wolf has checked the new one.",
  }),
  r("POST", "/v1/wolves/:name/connections/:id/sign-in", {
    body: StartSignInBodySchema,
    response: ConnectionResponseSchema,
    extra: ["conflict"],
    note: "Owner. Starts a sign-in or signs in again, voiding the earlier attempt. 409: used change id, a key connection, or disconnecting.",
  }),
  r("POST", "/v1/wolves/:name/connections/:id/sign-in/finish", {
    body: FinishSignInBodySchema,
    response: ConnectionResponseSchema,
    extra: ["conflict"],
    note: "Owner. 409 as for start, a stale fingerprint, or an attempt that is not the current unexpired one with an address.",
  }),
  r("POST", "/v1/wolves/:name/connections/:id/sign-out", {
    response: ConnectionResponseSchema,
    extra: ["conflict"],
    note: "Owner. Off at once and the rules are deleted; the connection stays. 409: a key connection, or disconnecting.",
  }),
  r("DELETE", "/v1/wolves/:name/connections/:id", {
    query: z.strictObject({ revokeAll: z.literal("1").optional() }),
    response: ConnectionResponseSchema,
    note: "Owner. Off at once; the answer is `disconnecting` until the wolf acknowledges, then the connection is gone. `revokeAll=1` also ends other wolves' Google sign-ins.",
  }),
  r("PUT", "/v1/wolves/:name/connections/:id/rules", {
    body: PutToolRulesBodySchema,
    response: z.strictObject({ ok: z.literal(true) }),
    extra: ["conflict"],
    note: "Owner. Merged over the existing rules. 409: an allow's hash is not the published one.",
  }),
  r("PUT", "/v1/wolves/:name/connection-key", {
    body: z.strictObject({ publicKey: WolfPublicKeySchema }),
    response: z.strictObject({ fingerprint: WolfKeyFingerprintSchema }),
    note: "Wolf actor. Registers the wolf's public key; the same key again changes nothing.",
  }),
  r("GET", "/v1/wolves/:name/connection-changes", {
    query: z.strictObject({ google: z.literal("1").optional() }),
    response: ListConnectionChangesResponseSchema,
    note: "Wolf actor. Unacknowledged changes, oldest first.",
  }),
  r("POST", "/v1/wolves/:name/connection-changes/:changeId/ack", {
    body: AckConnectionChangeBodySchema,
    response: z.strictObject({ ok: z.literal(true) }),
    note: "Wolf actor. The hub deletes the sealed key or pasted address on either outcome.",
  }),
  r("PUT", "/v1/wolves/:name/connections/:id/status", {
    body: ConnectionStatusBodySchema,
    response: z.strictObject({ ok: z.literal(true) }),
    note: "Wolf actor.",
  }),
  r("PUT", "/v1/wolves/:name/connections/:id/catalogue", {
    body: PublishCatalogueBodySchema,
    response: z.strictObject({ ok: z.literal(true) }),
    extra: ["too_large"],
    note: "Wolf actor. Replaces the whole list.",
  }),
  r("GET", "/v1/wolves/:name/connection-rules", {
    query: ConnectionRulesQuerySchema,
    response: ConnectionRulesResponseSchema,
    note: "Wolf actor. Read fresh before every service call.",
  }),
  r("GET", "/v1/google-client", { response: GoogleClientStatusSchema, note: "Owner. Never returns the secret." }),
  r("PUT", "/v1/google-client", { body: PutGoogleClientBodySchema, response: GoogleClientStatusSchema, note: "Owner." }),
  r("DELETE", "/v1/google-client", { response: GoogleClientStatusSchema, note: "Owner." }),
  r("POST", "/v1/wolves/:name/tool-asks", {
    body: FileToolAskBodySchema,
    response: ToolAskResponseSchema,
    extra: ["conflict"],
    note: "Wolf actor. Files a call for the owner. 409: too many open, or the same call was just declined.",
  }),
  r("GET", "/v1/wolves/:name/tool-asks", { response: ListToolAsksResponseSchema, note: "Wolf actor." }),
  r("POST", "/v1/wolves/:name/tool-asks/:id/claim", {
    body: ClaimToolAskBodySchema,
    response: ToolAskResponseSchema,
    extra: ["conflict"],
    note: "Wolf actor. approved becomes sending. 409: not approved, another attempt has it, or the digest differs.",
  }),
  r("POST", "/v1/wolves/:name/tool-asks/:id/result", {
    body: ToolAskResultBodySchema,
    response: ToolAskResponseSchema,
    extra: ["conflict"],
    note: "Wolf actor. Status only, never the result. 409: not this attempt.",
  }),
  r("POST", "/v1/helper/enrol", {
    credential: "enrol-code",
    body: HelperEnrolBodySchema,
    response: HelperEnrolResponseSchema,
    extra: ["unauthenticated"],
    note: "Trades a one-time code for a helper token and the hub's signing key.",
  }),
  r("GET", "/v1/helper/changes", { credential: "helper-token", response: HelperDeliveryResponseSchema, note: "Helper. The signed change under way." }),
  r("POST", "/v1/helper/ack", { credential: "helper-token", body: HelperAckBodySchema, response: ok, note: "Helper." }),
  r("PUT", "/v1/helper/status", { credential: "helper-token", body: HelperStatusBodySchema, response: ok, note: "Helper." }),
  r("PUT", "/v1/helper/catalogue", { credential: "helper-token", body: HelperCatalogueBodySchema, response: ok, note: "Helper. One service's tools." }),
  r("PUT", "/v1/helper/ask", {
    credential: "helper-token",
    body: HelperAskBodySchema,
    response: ok,
    extra: ["conflict"],
    note: "Helper. One call that waits for the owner, and what became of it. 409: too many, or the id is not this helper's.",
  }),
];
