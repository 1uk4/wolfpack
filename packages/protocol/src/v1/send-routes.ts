/**
 * The send-key rows (work-wolfpack-ojSjYN3); routes.ts spreads them in and passes its route builder as `r`. All answered by the hub.
 */
import { CreateSendKeyBodySchema, CreatedSendKeySchema, SendBodySchema, SendKeySchema, SendResponseSchema } from "../schema/work/send-keys.js";
import { PageQuerySchema, pageSchema } from "./pagination.js";
import type { Def, V1HttpMethod, V1Route } from "./routes.js";

type RouteBuilder = (method: V1HttpMethod, path: string, d?: Def) => V1Route;

export const sendRoutes = (r: RouteBuilder): V1Route[] => [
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
