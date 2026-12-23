/**
 * /v1 conformance harness (design 06 §3, verify/06.md). Walks V1_ROUTES against a running server and reports, per route:
 * `ok` (served and conforming), `pending` (not served yet or still legacy-shaped, allowed in `transition` mode), `skipped`
 * (not probed, with a reason) or `fail` (served as v1 but wrong: wrong status, wrong error envelope, a response with an
 * unknown field, an unknown request field accepted).
 *
 * Probing is non-destructive: GET routes are fetched with a placeholder id; write routes with a body get a body holding
 * one unknown field (must be 400 `invalid_request`); write routes with no body are skipped unless `probeMutating`.
 * A hub cannot enumerate its routes, so "undeclared route" is checked by probing `undeclaredProbes` (default: one path
 * that no table declares) and expecting a 404 envelope.
 *
 * Modes:
 * - `strict` (F18 onward): every deviation fails, an unserved route included.
 * - `transition` (today's hub, mostly not on /v1): only a route that is not served (404) or answers in the legacy shape
 *   (an error body that is not a v1 envelope, a 2xx body that is missing the response schema's keys) is `pending`.
 *   A route that answers in the v1 shape but wrongly (a valid v1 envelope with a wrong status or an undeclared code, a
 *   body with the schema's keys plus an unknown one or a wrong type, an unknown request field accepted by a route whose
 *   answer is v1-shaped) FAILS: it is a bug to fix, not a pending cutover.
 *
 * `:param` routes: a 404 for the placeholder id cannot tell "route not served" from "item not found". Pass `fixtures`
 * (route key `METHOD /path` to a real id; it replaces every `:param`) so the route is probed with an id that exists.
 * Without a fixture such a 404 is `pending` in transition and `fail` in strict ("needs a fixture"). With a fixture, a
 * v1 `not_found` envelope fails (the fixture id does not exist). Switch the default in hubd-contract.test.ts at F18.
 */
import { describe, expect, it } from "vitest";
import { V1ErrorEnvelopeSchema, V1_ERROR_STATUS, V1_ROUTES, type V1Route } from "../../v1/index.js";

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
  /** Route key (`GET /v1/threads/:id`) to the id of a real item, used for every `:param` of that route. */
  fixtures?: Record<string, string>;
}

export const PLACEHOLDER_ID = "conformance-missing";
const DEFAULT_UNDECLARED = ["GET /v1/__conformance_undeclared"];

const fill = (path: string, id: string) => path.replace(/:[A-Za-z]+/g, id);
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

function checkEnvelope(route: V1Route, status: number, env: { error: { code: string } }): string | undefined {
  if (!route.errors.includes(env.error.code as never)) return `error code ${env.error.code} is not declared for this route`;
  const want = (V1_ERROR_STATUS as Record<string, number>)[env.error.code];
  if (want !== status) return `error code ${env.error.code} must be status ${want}, got ${status}`;
  return undefined;
}

/** Does a body that failed the response schema still claim the v1 shape? Yes unless a top-level key of the schema is missing. */
function claimsV1Shape(body: unknown, issues: readonly { code: string; path: PropertyKey[] }[]): boolean {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return false;
  const o = body as Record<string, unknown>;
  return !issues.some((i) => i.code === "invalid_type" && i.path.length >= 1 && o[String(i.path[0])] === undefined);
}

type Probe = Required<Pick<ConformanceOptions, "baseUrl" | "mode" | "probeMutating" | "fixtures">> & { f: typeof fetch; headers: Record<string, string> };

async function probeRoute(route: V1Route, o: Probe): Promise<RouteVerdict> {
  const id = key(route);
  if (route.stream) return { route: id, status: "skipped", reason: "stream route, not probed" };
  const write = route.method !== "GET";
  if (write && !route.body && !o.probeMutating) return { route: id, status: "skipped", reason: "write route without a body, not probed (probeMutating off)" };
  const fixture = o.fixtures[id];
  const hasParams = route.path.includes(":");
  const init: RequestInit = { method: route.method, headers: { ...o.headers } };
  if (write && route.body) {
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
    init.body = JSON.stringify({ __conformance_unknown_field: true });
  }
  const res = await o.f(o.baseUrl + fill(route.path, fixture ?? PLACEHOLDER_ID), init);
  const body = await readJson(res);
  /** A deviation always fails in strict mode and when the answer is v1-shaped; a legacy-shaped answer is pending in transition. */
  const deviate = (why: string, v1Shaped: boolean): RouteVerdict =>
    o.mode === "strict" || v1Shaped
      ? { route: id, status: "fail", reason: why }
      : { route: id, status: "pending", reason: `differs from v1 (pending cutover): ${why}` };
  const env = V1ErrorEnvelopeSchema.safeParse(body);

  if (res.status === 404 && !hasParams) {
    return o.mode === "strict"
      ? { route: id, status: "fail", reason: "route not served (404)" }
      : { route: id, status: "pending", reason: "not served yet (pending cutover)" };
  }
  if (res.status === 404 && hasParams && !fixture) {
    const why = "404 for the placeholder id: cannot tell a missing route from a missing item, add a fixture id for this route";
    return o.mode === "strict" ? { route: id, status: "fail", reason: why } : { route: id, status: "pending", reason: why };
  }
  if (res.status === 404 && fixture && env.success && env.data.error.code === "not_found") {
    return { route: id, status: "fail", reason: "the fixture id was not found (404 not_found): fix the fixture" };
  }
  if (res.status >= 400) {
    if (!env.success) return deviate(`status ${res.status} without a valid error envelope: ${env.error.issues[0]?.message ?? "invalid"}`, false);
    const why = checkEnvelope(route, res.status, env.data);
    if (why) return deviate(why, true);
    if (write && route.body && res.status !== 400) return deviate(`unknown request field must be 400, got ${res.status}`, true);
    return { route: id, status: "ok" };
  }
  const parsed = route.response ? route.response.safeParse(body) : undefined;
  const v1Shaped = route.response === null ? body === undefined : parsed!.success;
  if (write && route.body) return deviate(`unknown request field accepted (status ${res.status})`, v1Shaped);
  if (parsed && !parsed.success) {
    const first = parsed.error.issues[0];
    return deviate(
      `response does not match the schema: ${first?.path.join(".") || "(root)"}: ${first?.message}`,
      claimsV1Shape(body, parsed.error.issues as never),
    );
  }
  return { route: id, status: "ok" };
}

/** Walk the table and return one verdict per route plus one per undeclared-route probe. Never throws on a verdict. */
export async function runConformance(opts: ConformanceOptions): Promise<RouteVerdict[]> {
  const o: Probe = {
    baseUrl: opts.baseUrl,
    mode: opts.mode ?? "transition",
    probeMutating: opts.probeMutating ?? false,
    fixtures: opts.fixtures ?? {},
    f: opts.fetch ?? fetch,
    headers: opts.headers ?? {},
  };
  const out: RouteVerdict[] = [];
  for (const route of opts.routes ?? V1_ROUTES) out.push(await probeRoute(route, o));
  for (const p of opts.undeclaredProbes ?? DEFAULT_UNDECLARED) {
    const [method, path] = p.split(" ") as [string, string];
    const res = await o.f(o.baseUrl + path, { method, headers: o.headers });
    await res.text();
    out.push(
      res.status === 404
        ? { route: `undeclared ${p}`, status: "ok" }
        : { route: `undeclared ${p}`, status: "fail", reason: `undeclared route answered ${res.status}, want 404` },
    );
  }
  return out;
}

/** Register the harness as vitest tests: one test, failing with every failed route listed. Pending/skipped are reported, not failed. */
export function runConformanceSuite(baseUrl: () => string, options: Omit<ConformanceOptions, "baseUrl"> = {}): void {
  describe("v1 conformance", () => {
    it("every V1_ROUTES entry is served as declared, and no undeclared route is served", async () => {
      const verdicts = await runConformance({ ...options, baseUrl: baseUrl() });
      const fails = verdicts.filter((v) => v.status === "fail");
      expect(fails.map((v) => `${v.route}: ${v.reason}`).join("\n"), "failing verdicts").toBe("");
    });
  });
}
