/**
 * The presence write rows: a console's own presence row and the live-load watch lease (work-wolfpack-8EwE4eg).
 * Split out of routes.ts, which spreads them back in; `r` is the route builder passed from there.
 */
import { z } from "zod";
import { ConsolePresenceBodySchema } from "../schema/activity/presence.js";
import { LoadHistoryResponseSchema } from "../schema/pack/load-history.js";
import type { Def, V1HttpMethod, V1Route } from "./routes.js";

type RouteBuilder = (method: V1HttpMethod, path: string, d?: Def) => V1Route;
const Ok = z.strictObject({ ok: z.literal(true) });

export const presenceRoutes = (r: RouteBuilder): V1Route[] => [
  r("PUT", "/v1/presence/consoles/:id", {
    body: ConsolePresenceBodySchema,
    response: Ok,
    minimal: true,
    extra: ["busy"],
    note: "F5-5: not in 06 section 3, added by decision 0017. Token-bound row; busy when the store is full.",
  }),

  r("GET", "/v1/presence/load-history", {
    response: LoadHistoryResponseSchema,
    note: "work-wolfpack-BSJufV0: each machine's last 3 minutes of CPU and memory, on the hub's clock (`now`). Memory only; filled while a watch lease is live.",
  }),
  r("PUT", "/v1/presence/watch", {
    response: z.undefined(),
    minimal: true,
    note: "work-wolfpack-8EwE4eg: a console renews its live-load watch lease (204, no body; optional header x-wolfpack-watch-id, 1-64 of [A-Za-z0-9_-], makes the lease per tab); the hub asks workers for 1 s load while a lease is live.",
  }),
  r("DELETE", "/v1/presence/watch", {
    response: z.undefined(),
    minimal: true,
    note: "work-wolfpack-8EwE4eg: a console drops its live-load watch lease (204, no body; same optional x-wolfpack-watch-id header).",
  }),
];
