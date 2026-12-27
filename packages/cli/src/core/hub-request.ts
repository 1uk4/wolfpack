/**
 * One request to a hub route the SDK has no method for yet (maintenance, workspace doctor).
 * - unreachable hub: `unavailable`
 * - 405 and 501: `not_ready` (the hub has not shipped the route); 404 is `not_ready` only when the body carries no hub
 *   error code, so a real `not_found` from the hub keeps its code
 * - any other failure: the hub's error code and message (or one derived from the status)
 * - a 200 that is not JSON (a proxy page, say): `failed`
 */
import { CliError } from "../cli/errors.js";

export async function hubRequest(doFetch: typeof fetch, hub: string, route: string, init: RequestInit, notReady: string): Promise<unknown> {
  let res: Response;
  try {
    res = await doFetch(`${hub.replace(/\/+$/, "")}${route}`, init);
  } catch (e) {
    throw new CliError("unavailable", `cannot reach the hub at ${hub}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const text = await res.text();
  let json: unknown;
  let parsed = true;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = false;
  }
  const body = (json && typeof json === "object" ? json : {}) as { code?: unknown; message?: unknown; error?: { code?: unknown; message?: unknown } };
  const code = typeof body.error?.code === "string" ? body.error.code : typeof body.code === "string" ? body.code : undefined;
  const message = typeof body.error?.message === "string" ? body.error.message : typeof body.message === "string" ? body.message : undefined;

  if (res.status === 405 || res.status === 501 || (res.status === 404 && !code)) throw new CliError("not_ready", notReady);
  if (res.ok) {
    if (!parsed)
      throw new CliError("failed", `the hub at ${hub} answered ${res.status} with a body that is not JSON (is something else answering on that address?)`);
    return json;
  }
  throw new CliError(code ?? (res.status === 401 ? "unauthenticated" : res.status === 403 ? "forbidden" : "failed"), message ?? `hub answered ${res.status}`);
}
