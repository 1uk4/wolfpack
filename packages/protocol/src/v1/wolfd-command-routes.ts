/**
 * The wolfd routes workerd calls: hub commands and the drain. No SDK operation names them; routes.ts lists them from here.
 */
import type { z } from "zod";
import {
  WolfFlushObservationsBodySchema,
  WolfFlushObservationsResponseSchema,
  WolfGraduationBusyBodySchema,
  WolfGraduationBusyResponseSchema,
  WolfGraduationPromoteBodySchema,
  WolfGraduationPromoteResponseSchema,
} from "../schema/work/work-observations.js";
import { DrainRequestSchema, DrainStatusSchema } from "../schema/work/drain.js";
import { LOOP_WOLFD_ROUTES } from "../schema/work/loop-run.js";
import { SEND_WOLFD_ROUTES } from "../schema/work/send-keys.js";
import { WOLF_MESSAGE_WOLFD_ROUTES } from "../schema/work/wolf-messages.js";

interface CommandRoute {
  method?: "PUT" | "GET" | "DELETE";
  path: string;
  body?: z.ZodType;
  response: z.ZodType;
}

export const WOLFD_COMMAND_ROUTES: readonly CommandRoute[] = [
  { path: "/v1/wolves/:name/work/observations/flush", body: WolfFlushObservationsBodySchema, response: WolfFlushObservationsResponseSchema },
  { path: "/v1/wolves/:name/work/graduation/busy", body: WolfGraduationBusyBodySchema, response: WolfGraduationBusyResponseSchema },
  ...LOOP_WOLFD_ROUTES,
  ...WOLF_MESSAGE_WOLFD_ROUTES,
  ...SEND_WOLFD_ROUTES,
  { path: "/v1/wolves/:name/work/graduation/promote", body: WolfGraduationPromoteBodySchema, response: WolfGraduationPromoteResponseSchema },
  { method: "PUT", path: "/v1/wolves/:name/drain", body: DrainRequestSchema, response: DrainStatusSchema },
  { method: "GET", path: "/v1/wolves/:name/drain", response: DrainStatusSchema },
  { method: "DELETE", path: "/v1/wolves/:name/drain", response: DrainStatusSchema },
];
