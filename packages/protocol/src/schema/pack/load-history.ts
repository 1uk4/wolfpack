import { z } from "zod";

export const LOAD_HISTORY_POINTS = 180;
export const LOAD_HISTORY_MS = LOAD_HISTORY_POINTS * 1000;

const Pct = z.number().min(0).max(100);
const Time = z.number().int().nonnegative();
/** One reading. `memPct` is absent when memory was not read that second. */
export const LoadPointSchema = z.object({ at: Time, cpuPct: Pct, memPct: Pct.optional() });
export type LoadPoint = z.infer<typeof LoadPointSchema>;
const Points = z.array(LoadPointSchema).max(LOAD_HISTORY_POINTS);

/** Worker -> hub: the readings kept when a watch starts. `at` and `now` are the worker's clock, so the hub uses only the ages. */
export const LinkLoadHistorySchema = z.object({ t: z.literal("load.history"), now: Time, points: Points });
/** `now` and every `at` are the hub's clock. */
export const LoadHistoryResponseSchema = z.object({ now: Time, machines: z.array(z.object({ id: z.string().min(1).max(64), points: Points })) });
