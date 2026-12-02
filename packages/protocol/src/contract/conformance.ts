/**
 * /v1 conformance harness (design 06 §3, verify/06.md). Walks V1_ROUTES against a running server and reports, per route:
 * `ok` (served and conforming), `pending` (not served yet, allowed in `transition` mode), `skipped` (not probed, with a
 * reason) or `fail` (served but wrong status, wrong error envelope, or a response with an unknown field).
 *
 * Probing is non-destructive: GET routes are fetched with a placeholder id; write routes with a body get a body holding
 * one unknown field (must be 400 `invalid_request`); write routes with no body are skipped unless `probeMutating`.
 * A hub cannot enumerate its routes, so "undeclared route" is checked by probing `undeclaredProbes` (default: one path
 * that no table declares) and expecting a 404 envelope.
 *
 * Modes: `transition` (today's hub, mostly not on /v1: an unserved route is `pending`) and `strict` (F18 onward:
 * an unserved route fails). Switch the default in hubd.contract.test.ts at F18.
 */
import { describe, expect, it } from "vitest";
import { V1ErrorEnvelopeSchema, V1_ERROR_STATUS, V1_ROUTES, type V1Route } from "../v1/index.js";

export type ConformanceMode = "transition" | "strict";
export type RouteVerdict = { route: string; status: "ok" | "pending" | "skipped" | "fail"; reason?: string };

export interface ConformanceOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  headers?: Record<string, string>;
  mode?: ConformanceMode;
  routes?: readonly V1Route[];
  /** Also probe write routes that take no body (they may act on the placeholder id). Default false. */
  probeMutating?: boolean;
  /** `METHOD /path` probes that must be answered 404 (undeclared routes). */
  undeclaredProbes?: string[];
}

export const PLACEHOLDER_ID = "conformance-missing";
const DEFAULT_UNDECLARED = ["GET /v1/__conformance_undeclared"];

const concrete = (path: string) => path.replace(/:[A-Za-z]+/g, PLACEHOLDER_ID);
const key = (r: V1Route) => `${r.method} ${r.path}`;

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return Symbol.for("not-json");
  }
}

function checkEnvelope(route: V1Route, status: number, body: unknown): string | undefined {
  const env = V1ErrorEnvelopeSchema.safeParse(body);
  if (!env.success) return `status ${status} without a valid error envelope: ${env.error.issues[0]?.message ?? "invalid"}`;
  if (!route.errors.includes(env.data.error.code)) return `error code ${env.data.error.code} is not declared for this route`;
  const want = V1_ERROR_STATUS[env.data.error.code];
  if (want !== status) return `error code ${env.data.error.code} must be status ${want}, got ${status}`;
  return undefined;
}

/** A deviation fails in strict mode; in transition mode today's hub may differ, so it is reported as pending. */
function downgrade(mode: ConformanceMode, route: string, why: string): RouteVerdict {
  return mode === "strict" ? { route, status: "fail", reason: why } : { route, status: "pending", reason: `differs from v1 (pending cutover): ${why}` };
}

async function probeRoute(route: V1Route, o: Required<Pick<ConformanceOptions, "baseUrl" | "mode" | "probeMutating">> & { f: typeof fetch; headers: Record<string, string> }): Promise<RouteVerdict> {
  const id = key(route);
  if (route.stream) return { route: id, status: "skipped", reason: "stream route, not probed" };
  const write = route.method !== "GET";
  if (write && !route.body && !o.probeMutating) return { route: id, status: "skipped", reason: "write route without a body, not probed (probeMutating off)" };
  const init: RequestInit = { method: route.method, headers: { ...o.headers } };
  if (write && route.body) {
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
    init.body = JSON.stringify({ __conformance_unknown_field: true });
  }
  const res = await o.f(o.baseUrl + concrete(route.path), init);
  const body = await readJson(res);
  const hasParams = route.path.includes(":");
  if (res.status === 404 && !hasParams) {
    return o.mode === "strict"
      ? { route: id, status: "fail", reason: "route not served (404)" }
      : { route: id, status: "pending", reason: "not served yet (pending cutover)" };
  }
  if (res.status >= 400) {
    const why = checkEnvelope(route, res.status, body);
    if (why) {
      return downgrade(o.mode, id, why);
    }
    if (write && route.body && res.status !== 400) return downgrade(o.mode, id, `unknown request field must be 400, got ${res.status}`);
    return { route: id, status: "ok" };
  }
  if (write && route.body) return downgrade(o.mode, id, `unknown request field accepted (status ${res.status})`);
  if (route.response === null) return { route: id, status: "ok" };
  const parsed = route.response.safeParse(body);
  if (!parsed.success) {
    const why = `response does not match the schema: ${parsed.error.issues[0]?.path.join(".") || "(root)"}: ${parsed.error.issues[0]?.message}`;
    return downgrade(o.mode, id, why);
  }
  return { route: id, status: "ok" };
}

/** Walk the table and return one verdict per route plus one per undeclared-route probe. Never throws on a verdict. */
export async function runConformance(opts: ConformanceOptions): Promise<RouteVerdict[]> {
  const o = {
    baseUrl: opts.baseUrl,
    mode: opts.mode ?? "transition",
    probeMutating: opts.probeMutating ?? false,
    f: opts.fetch ?? fetch,
    headers: opts.headers ?? {},
  };
  const out: RouteVerdict[] = [];
  for (const route of opts.routes ?? V1_ROUTES) out.push(await probeRoute(route, o));
  for (const p of opts.undeclaredProbes ?? DEFAULT_UNDECLARED) {
    const [method, path] = p.split(" ") as [string, string];
    const res = await o.f(o.baseUrl + path, { method, headers: o.headers });
    await res.text();
    out.push(res.status === 404 ? { route: `undeclared ${p}`, status: "ok" } : { route: `undeclared ${p}`, status: "fail", reason: `undeclared route answered ${res.status}, want 404` });
  }
  return out;
}

/** Register the harness as vitest tests: one test, failing with every failed route listed. Pending/skipped are reported, not failed. */
export function runConformanceSuite(baseUrl: () => string, options: Omit<ConformanceOptions, "baseUrl"> = {}): void {
  describe("v1 conformance", () => {
    it("every V1_ROUTES entry is served as declared, and no undeclared route is served", async () => {
      const verdicts = await runConformance({ ...options, baseUrl: baseUrl() });
      const fails = verdicts.filter((v) => v.status === "fail");
      expect(fails.map((v) => `${v.route}: ${v.reason}`)).toEqual([]);
    });
  });
}
