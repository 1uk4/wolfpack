/**
 * Owner-only hub maintenance routes (decision 0003): POST /v1/hub/maintenance/<op> for `kb-retire` and `rebuild`.
 * The SDK has no method for them yet, so this is a small fetch with the resolved hub and token.
 * A hub that has not shipped the route answers 404 or 405: that is `not_ready` (exit 6), not `not_found`.
 */
import { CliError } from "./cli/errors.js";
import { realDeps, resolveAuth, type ResolveDeps } from "./cli/resolve.js";
import type { Ctx } from "./cli/table.js";

export type MaintenanceOp = "kb-retire" | "rebuild";

export async function callMaintenance(ctx: Pick<Ctx, "hub" | "profile" | "token">, op: MaintenanceOp, body: unknown, deps: ResolveDeps = realDeps()): Promise<unknown> {
  const r = resolveAuth(ctx, deps);
  const doFetch = deps.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${r.hub.replace(/\/+$/, "")}/v1/hub/maintenance/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(r.token ? { authorization: `Bearer ${r.token}` } : {}) },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new CliError("unavailable", `cannot reach the hub at ${r.hub}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (res.status === 404 || res.status === 405) throw new CliError("not_ready", `this hub does not serve ${op} yet (POST /v1/hub/maintenance/${op}); update the hub`);
  const text = await res.text();
  let json: unknown;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  if (res.ok) return json;
  const e = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
  const code = e?.code ?? (res.status === 401 ? "unauthenticated" : res.status === 403 ? "forbidden" : "failed");
  throw new CliError(code, e?.message ?? `hub answered ${res.status}`);
}
