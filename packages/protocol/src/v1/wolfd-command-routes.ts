/**
 * The wolfd routes workerd calls to carry out a hub command. No SDK operation names them; routes.ts lists them from here.
 */
import {
  WolfFlushObservationsBodySchema,
  WolfFlushObservationsResponseSchema,
  WolfGraduationBusyBodySchema,
  WolfGraduationBusyResponseSchema,
  WolfGraduationPromoteBodySchema,
  WolfGraduationPromoteResponseSchema,
} from "../schema/work/work-observations.js";
import { LOOP_WOLFD_ROUTES } from "../schema/work/loop-run.js";
import { SEND_WOLFD_ROUTES } from "../schema/work/send-keys.js";
import { WOLF_MESSAGE_WOLFD_ROUTES } from "../schema/work/wolf-messages.js";

export const WOLFD_COMMAND_ROUTES = [
  { path: "/v1/wolves/:name/work/observations/flush", body: WolfFlushObservationsBodySchema, response: WolfFlushObservationsResponseSchema },
  { path: "/v1/wolves/:name/work/graduation/busy", body: WolfGraduationBusyBodySchema, response: WolfGraduationBusyResponseSchema },
  ...LOOP_WOLFD_ROUTES,
  ...WOLF_MESSAGE_WOLFD_ROUTES,
  ...SEND_WOLFD_ROUTES,
  { path: "/v1/wolves/:name/work/graduation/promote", body: WolfGraduationPromoteBodySchema, response: WolfGraduationPromoteResponseSchema },
];
