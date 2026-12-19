/**
 * The glue-backed HubPort. `hub()` is a module-level seam for now: it creates the default port on first use, `bindHub` /
 * `resetHub` override it. Explicit injection comes with the router task (work-wolfpack-wzPC45U), when services get a context.
 */
import { hubEventsTargetFrom, postWorkObservations, publishActivity, watchApprovals, workHub } from "@wolfpack/client/glue";
import type { HubPort } from "../ports/hub.js";

export const hubAdapter: HubPort = {
  targetFrom: hubEventsTargetFrom,
  work: workHub,
  watchApprovals,
  postObservations: postWorkObservations,
  publishActivity,
};

let bound: HubPort | undefined;
export function hub(): HubPort { return bound ?? hubAdapter; }
export function bindHub(port: HubPort): void { bound = port; }
export function resetHub(): void { bound = undefined; }
