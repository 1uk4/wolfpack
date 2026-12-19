import type { RouteDef } from "../router.js";

export function wolvesRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/wolves",
      handler: (c) => {
        // The v1 page (rows carry `state`); `wolves` stays for the probes that read it (workerd proxy and supervisor, socket checks).
        const s = c.svc.wolfSummary();
        c.json(200, { items: [{ ...s, state: s.status }], next: null, wolves: [s] });
      },
    },
  ];
}
