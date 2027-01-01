import { LimitsPostAckSchema, LimitsPostBodySchema, LimitsViewSchema } from "./limits.js";
import { UsagePageSchema, UsageQuerySchema, UsageStatsQuerySchema, UsageStatsSchema, UsageSummaryAckSchema, UsageSummaryBodySchema } from "./usage.js";
import type { V1ErrorCode } from "./errors.js";
import type { Def, V1HttpMethod, V1Route } from "./routes.js";

type RouteBuilder = (method: V1HttpMethod, path: string, d?: Def) => V1Route;

export const usageRoutes = (r: RouteBuilder, idem: readonly V1ErrorCode[]): V1Route[] => [
  r("GET", "/v1/usage", { query: UsageQuerySchema, response: UsagePageSchema, note: "Daily summary rows (10-usage §7). Owner and device tokens." }),
  r("GET", "/v1/usage/stats", {
    query: UsageStatsQuerySchema,
    response: UsageStatsSchema,
    note: "Grouped totals. by=project groups by the feature the work belongs to and titles each group.",
  }),
  r("POST", "/v1/usage", {
    body: UsageSummaryBodySchema,
    response: UsageSummaryAckSchema,
    extra: [...idem],
    note: "Replaces the (machine, day) summary. Owner, device, or the machine own token.",
  }),
  r("GET", "/v1/limits", {
    response: LimitsViewSchema,
    note: "Plan limits merged across machines, one entry per provider account. Owner, device and wolf tokens.",
  }),
  r("POST", "/v1/limits", {
    body: LimitsPostBodySchema,
    response: LimitsPostAckSchema,
    extra: [...idem],
    note: "Replaces the machine's readings. The machine's own token only.",
  }),
];
