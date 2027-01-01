import { z } from "zod";
import { PushStatusSchema, PushSubscriptionBodySchema } from "../../schema/hub/push.js";
import type { Def, V1HttpMethod, V1Route } from "../routes.js";

type RouteBuilder = (method: V1HttpMethod, path: string, d?: Def) => V1Route;

export const pushRoutes = (r: RouteBuilder): V1Route[] => [
  r("GET", "/v1/push", {
    response: PushStatusSchema,
    extra: ["not_configured"],
    note: "The hub's push key and this device's subscription state. Console and browser tokens only.",
  }),
  r("PUT", "/v1/push/subscription", {
    body: PushSubscriptionBodySchema,
    response: z.undefined(),
    extra: ["busy", "not_configured"],
    note: "Stores this token's one subscription (204). The endpoint must be a known push service.",
  }),
  r("DELETE", "/v1/push/subscription", {
    response: z.undefined(),
    extra: ["busy", "not_configured"],
    note: "Removes this token's subscription (204).",
  }),
  r("POST", "/v1/push/active", {
    response: z.undefined(),
    note: "This console is in use (204): every device's pushes are held for 40 s, each item at most 15 minutes. Sent every 20 s while focused with recent input.",
  }),
];
