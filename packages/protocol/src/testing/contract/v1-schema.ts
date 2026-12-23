import type { z } from "zod";
import { findV1Route } from "../../v1/routes.js";

/* oxlint-disable @typescript-eslint/no-explicit-any */
/** The JSON (typed loosely: the suites check shapes at runtime) response schema of one V1_ROUTES entry, by method and path. Throws when the route is missing or streams. */
export function v1Schema(method: string, path: string): z.ZodType<any> {
  const route = findV1Route(method, path);
  if (!route?.response) throw new Error(`no V1 JSON route for ${method} ${path}`);
  return route.response as z.ZodType<any>;
}

/** The concrete path of a V1_ROUTES entry by its key (`"GET /v1/threads/:id"`), each `:param` filled and encoded. Throws when the route is missing. */
export function v1Path(key: string, params: Record<string, string> = {}): string {
  const i = key.indexOf(" ");
  const route = findV1Route(key.slice(0, i), key.slice(i + 1));
  if (!route) throw new Error(`no V1 route ${key}`);
  return route.path.replace(/:([A-Za-z]+)/g, (_, k: string) => {
    if (params[k] === undefined) throw new Error(`${key}: missing path param ${k}`);
    return encodeURIComponent(params[k]);
  });
}
