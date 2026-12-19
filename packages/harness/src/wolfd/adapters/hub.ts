/**
 * The glue-backed HubPort. `hub()` returns the default port. Explicit injection comes with the router task (work-wolfpack-wzPC45U), when services get a context.
 */
import { hubEventsTargetFrom, postWorkObservations, publishActivity, watchApprovals, workHub } from "@wolfpack/client/glue";
import * as node from "@wolfpack/client/node";
import type { HubPort } from "../ports/hub.js";

export const hubAdapter: HubPort = {
  ...node,
  targetFrom: hubEventsTargetFrom,
  work: workHub,
  watchApprovals,
  postObservations: postWorkObservations,
  publishActivity,
};

export function hub(): HubPort { return hubAdapter; }
