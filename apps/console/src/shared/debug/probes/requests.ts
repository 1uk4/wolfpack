import { createV1RouteMatcher, V1_ROUTES } from "@wolfpack/protocol";
import { at, observe, type Probe } from "../probe";

const match = createV1RouteMatcher(Object.fromEntries(V1_ROUTES.map((r) => [`${r.method} ${r.path}`, r.path])));
const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"];

function routeOf(path: string): { route?: string; thread?: string } {
  for (const method of METHODS) {
    const hit = match(method, path);
    if (!hit || hit === "method") continue;
    const route = hit.route.path;
    return { route, ...(route.startsWith("/v1/threads/:id") ? { thread: hit.params.id } : {}) };
  }
  return {};
}

export const requests: Probe = (emit) =>
  observe("resource", (e) => {
    const { pathname } = new URL(e.name);
    const api = /\/(v1\/.*|healthz)$/.exec(pathname);
    if (!api) return;
    const { route, thread } = routeOf(api[0]);
    const bytes = (e as PerformanceResourceTiming).encodedBodySize;
    const trace = (e as PerformanceResourceTiming).serverTiming?.find((s) => s.name === "trace")?.description;
    emit({
      t: at(e),
      kind: "span",
      name: "request",
      ms: e.duration,
      bytes,
      ...(trace && /^[0-9a-f]{16}$/.test(trace) ? { trace } : {}),
      ...(thread && /^[A-Za-z0-9][A-Za-z0-9_.:~/-]{0,79}$/.test(thread) ? { ids: { thread } } : {}),
      ...(route ? { tags: { route } } : {}),
    });
  });
