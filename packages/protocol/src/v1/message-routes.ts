/**
 * The message rows: wolf to wolf (work-wolfpack-5lTvLWP) and send keys (work-wolfpack-ojSjYN3). Split out of routes.ts, which spreads them back in; `r` is the route builder passed from there.
 */
import { z } from "zod";
import { CreateSendKeyBodySchema, CreatedSendKeySchema, SendBodySchema, SendKeySchema, SendResponseSchema } from "../schema/work/send-keys.js";
import { PromoteWolfMessageResponseSchema } from "../schema/work/work-approvals.js";
import {
  CreateWolfMessageBodySchema,
  DeclineWolfMessageBodySchema,
  WolfMessageListResponseSchema,
  WolfMessageResponseSchema,
  WolfMessageStatusSchema,
} from "../schema/work/wolf-messages.js";
import { PageQuerySchema, pageSchema } from "./pagination.js";
import type { Def, V1HttpMethod, V1Route } from "./routes.js";

type RouteBuilder = (method: V1HttpMethod, path: string, d?: Def) => V1Route;

export const messageRoutes = (r: RouteBuilder): V1Route[] => [
  r("POST", "/v1/wolves/:name/messages", {
    body: CreateWolfMessageBodySchema,
    response: WolfMessageResponseSchema,
    extra: ["conflict"],
    note: "A wolf's host only: its home thread writes to another wolf. Stored pending; nothing is delivered until the owner sends it. 201.",
  }),
  r("GET", "/v1/messages", {
    query: z.object({ wolf: z.string().optional(), status: WolfMessageStatusSchema.optional(), limit: z.coerce.number().int().min(1).max(200).optional() }),
    response: WolfMessageListResponseSchema,
    note: "Owner only, newest first.",
  }),
  r("POST", "/v1/messages/:id/send", {
    response: WolfMessageResponseSchema,
    note: "Owner only. The first decision wins; a later call returns the message as it is.",
  }),
  r("POST", "/v1/messages/:id/decline", { body: DeclineWolfMessageBodySchema, response: WolfMessageResponseSchema, minimal: true }),
  r("POST", "/v1/messages/:id/promote", {
    response: PromoteWolfMessageResponseSchema,
    extra: ["conflict"],
    note: "The sender's host only: files one approval request for a pending message (idempotent).",
  }),
  r("POST", "/v1/send", {
    credential: "send-key",
    body: SendBodySchema,
    response: SendResponseSchema,
    extra: ["too_large"],
    note: "The send key is the only credential that opens this route, and it opens no other. No login or token scope does.",
  }),
  r("GET", "/v1/send-keys", { query: PageQuerySchema, response: pageSchema(SendKeySchema), note: "Owner only." }),
  r("POST", "/v1/send-keys", { body: CreateSendKeyBodySchema, response: CreatedSendKeySchema, note: "Owner only." }),
  r("DELETE", "/v1/send-keys/:id", { note: "Owner only. Switches the key off and drops its waiting messages." }),
];
