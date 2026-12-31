import type { RouteDef } from "./router.js";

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
  ];
}
