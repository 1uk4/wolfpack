import type { RouteDef } from "../router.js";

/** The SSE routes: each handler writes to `c.res` itself (headers, flushing and close cleanup live with the stream). */
export function streamsRoutes(): RouteDef[] {
  return [
    { key: "GET /v1/threads/:id/stream", handler: (c) => c.svc.checkThread(c.params.id).stream(c.req, c.res, c.url, c.svc.boot) },
    { key: "GET /v1/wolves/:name/activity", wolfScoped: true, handler: (c) => c.svc.streams.activity(c.req, c.res, c.url) },
    { key: "GET /v1/wolves/:name/events", wolfScoped: true, handler: (c) => c.svc.streams.memory(c.req, c.res) },
  ];
}
