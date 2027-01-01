/**
 * The glue-backed HubPort. `hub()` returns the default port. Explicit injection comes with the router task (work-wolfpack-wzPC45U), when services get a context.
 */
import { isV1Error } from "@wolfpack/client";
import { hubEventsTargetFrom, postWorkObservations, publishActivity, watchApprovals, workHub } from "@wolfpack/client/glue";
import * as node from "@wolfpack/client/node";
import type { HubPort } from "../ports/hub.js";

const hubAdapter: HubPort = {
  ...node,
  targetFrom: hubEventsTargetFrom,
  work: workHub,
  watchApprovals,
  isInvalidRequest: (e) => isV1Error(e, "invalid_request"),
  postObservations: postWorkObservations,
  publishActivity,
};

export function hub(): HubPort {
  return hubAdapter;
}
