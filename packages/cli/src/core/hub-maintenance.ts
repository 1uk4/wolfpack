/**
 * Owner-only hub maintenance routes (decision 0003): POST /v1/hub/maintenance/<op> for `kb-retire` and `rebuild`.
 * The SDK has no method for them yet, so this is a small fetch with the resolved hub and token.
 * A hub that has not shipped the route answers 405, 501 or a 404 without a hub error code: that is `not_ready` (exit 6), not `not_found` (see hub-request.ts).
 */
import { hubRequest } from "./hub-request.js";
import { realDeps, resolveAuth, type ResolveDeps } from "../cli/resolve.js";
import type { Ctx } from "../cli/table.js";

export type MaintenanceOp = "kb-retire" | "rebuild";

export async function callMaintenance(
  ctx: Pick<Ctx, "hub" | "profile" | "token">,
  op: MaintenanceOp,
  body: unknown,
  deps: ResolveDeps = realDeps(),
): Promise<unknown> {
  const r = resolveAuth(ctx, deps);
  return hubRequest(
    deps.fetch ?? fetch,
    r.hub,
    `/v1/hub/maintenance/${op}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(r.token ? { authorization: `Bearer ${r.token}` } : {}) },
      body: JSON.stringify(body),
    },
    `this hub does not serve ${op} yet (POST /v1/hub/maintenance/${op}); update the hub`,
  );
}
