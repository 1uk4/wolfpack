import { DrainRequestSchema } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { RouteCtx, RouteDef } from "./router.js";

const drainOf = (c: RouteCtx) => {
  if (!c.svc.drain) throw new HttpError("engine_error", "this wolf cannot drain");
  return c.svc.drain;
};

export function wolvesRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/wolves",
      handler: (c) => {
        const s = c.svc.wolfSummary();
        // `wolves` is for workerd and socket probes. `running` is asked by header: the /v1 schema is strict.
        const running = c.req.headers["x-wolfpack-running"] ? { running: c.svc.runningThreads() } : {};
        c.json(200, { items: [{ ...s, state: s.status }], next: null, wolves: [s], ...running });
      },
    },
    {
      key: "PUT /v1/wolves/:name/drain",
      wolfScoped: true,
      handler: async (c) => {
        const b = DrainRequestSchema.safeParse(await c.body());
        if (!b.success) throw new HttpError("invalid_request", "body must be {id, hold, leaseSeconds, limitSeconds?}");
        c.json(200, drainOf(c).start(b.data));
      },
    },
    { key: "GET /v1/wolves/:name/drain", wolfScoped: true, handler: (c) => c.json(200, drainOf(c).status()) },
    { key: "DELETE /v1/wolves/:name/drain", wolfScoped: true, handler: (c) => c.json(200, drainOf(c).cancel(c.url.searchParams.get("id") ?? undefined)) },
  ];
}
