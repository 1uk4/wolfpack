/** The client half of `observations.flush` (F7-8): `POST /v1/work/:id/observations` through the SDK, in chunks the hub accepts. */
import { WORK_OBSERVATIONS_POST_MAX } from "@wolfpack/protocol";
import { createV1Client } from "../index.js";
import type { HubEventsTarget } from "./hub-events.js";

export interface WorkObservation {
  id: string;
  content: string;
  timestamp: string;
  work: string;
  feature?: string;
}

export async function postWorkObservations(target: HubEventsTarget, workId: string, wolf: string, observations: WorkObservation[]): Promise<void> {
  const client = createV1Client({ baseUrl: target.url.replace(/\/$/, ""), token: target.token, client: "wolfd/1.0.0" });
  for (let i = 0; i < observations.length; i += WORK_OBSERVATIONS_POST_MAX) {
    const chunk = observations.slice(i, i + WORK_OBSERVATIONS_POST_MAX);
    const left = observations.length - i - chunk.length;
    await client.work.postObservations({ path: { id: workId }, query: { wolf }, body: { observations: chunk, pending: left } });
  }
}
