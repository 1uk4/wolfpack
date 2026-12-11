import type { z } from "zod";
import { findV1Route } from "../v1/routes.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The JSON (typed loosely: the suites check shapes at runtime) response schema of one V1_ROUTES entry, by method and path. Throws when the route is missing or streams. */
export function v1Schema(method: string, path: string): z.ZodType<any> {
  const route = findV1Route(method, path);
  if (!route?.response) throw new Error(`no V1 JSON route for ${method} ${path}`);
  return route.response as z.ZodType<any>;
}
