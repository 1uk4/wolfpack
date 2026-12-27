/** Posts one batch to the hub's `POST /v1/activity`. `status` is set for the answers the caller's breaker reads (401/403/404); a 2xx the SDK could not parse was still accepted. Other failures throw. */
import type { ActivityEvent } from "@wolfpack/protocol";
import { createV1Client, isV1Error } from "../index.js";
import type { HubEventsTarget } from "./hub-events.js";

export async function publishActivity(
  target: HubEventsTarget,
  events: ActivityEvent[],
  o: { timeoutMs: number; fetch?: typeof fetch },
): Promise<{ ok: boolean; status: number }> {
  const hub = createV1Client({
    baseUrl: target.url.replace(/\/$/, ""),
    ...(target.token ? { token: target.token } : {}),
    ...(o.fetch ? { fetch: o.fetch } : {}),
    requestTimeoutMs: o.timeoutMs,
  });
  try {
    await hub.activity.publish({ body: { v: 1, events } });
    return { ok: true, status: 0 };
  } catch (e) {
    if (isV1Error(e) && (e.status === 401 || e.status === 403 || e.status === 404)) return { ok: false, status: e.status };
    if (isV1Error(e, "bad_response") && (e.status ?? 0) >= 200 && (e.status ?? 0) < 300) return { ok: true, status: 0 };
    throw e;
  }
}
