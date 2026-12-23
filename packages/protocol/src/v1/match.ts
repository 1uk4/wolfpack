import { V1_ROUTES, type V1Route } from "./routes.js";

/**
 * A server's name table over V1_ROUTES: `METHOD /path` (a V1_ROUTES key) to the handler that serves it, as a bare name or a row
 * `{ name, ... }` carrying the server's own extras (hubd: `hub`, `public`). V1_ROUTES is the one route table; each server
 * (hubd, wolfd) keeps only its own name table and dispatches through `createV1RouteMatcher`.
 */
export type V1RouteNameTable<E extends string | { name: string } = string | { name: string }> = Readonly<Record<string, E>>;

export interface V1RouteMatch<E> {
  name: string;
  route: V1Route;
  /** The table row that matched. */
  entry: E;
  params: Record<string, string>;
}

/** `undefined` = no such path in the table; `"method"` = the path exists with another method. */
export type V1RouteMatcher<E> = (method: string, pathname: string) => V1RouteMatch<E> | "method" | undefined;

/** A literal segment beats a `:param` at the same position (`/v1/machines/keys` before `/v1/machines/:id`). */
const bySpecificity = (a: { segments: string[] }, b: { segments: string[] }): number => {
  for (let i = 0; i < Math.min(a.segments.length, b.segments.length); i++) {
    const pa = a.segments[i]!.startsWith(":"),
      pb = b.segments[i]!.startsWith(":");
    if (pa !== pb) return pa ? 1 : -1;
  }
  return 0;
};

/** Compile a name table into a matcher over the V1_ROUTES rows it names. Rows whose key is not a V1 route are ignored (servers guard that in a test). */
export function createV1RouteMatcher<E extends string | { name: string }>(table: V1RouteNameTable<E>): V1RouteMatcher<E> {
  const compiled = V1_ROUTES.flatMap((route) => {
    const entry = table[`${route.method} ${route.path}`];
    if (entry === undefined) return [];
    return [{ name: typeof entry === "string" ? entry : entry.name, entry, route, segments: route.path.split("/").filter(Boolean) }];
  });
  return (method, pathname) => {
    const parts = pathname.split("/").filter(Boolean);
    let pathHit = false;
    let best: (typeof compiled)[number] | undefined;
    let bestParams: Record<string, string> = {};
    for (const c of compiled) {
      if (c.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < parts.length && ok; i++) {
        const seg = c.segments[i]!;
        if (seg.startsWith(":")) {
          try {
            params[seg.slice(1)] = decodeURIComponent(parts[i]!);
          } catch {
            ok = false;
          }
        } else ok = seg === parts[i];
      }
      if (!ok) continue;
      pathHit = true;
      if (c.route.method === method && (!best || bySpecificity(c, best) < 0)) {
        best = c;
        bestParams = params;
      }
    }
    if (best) return { name: best.name, route: best.route, entry: best.entry, params: bestParams };
    return pathHit ? "method" : undefined;
  };
}
