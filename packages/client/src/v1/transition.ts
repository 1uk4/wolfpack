/**
 * TRANSITION SHIM. Delete this whole module at F18 (hub and wolfd serve the strict /v1 table; see
 * docs/architecture/decisions/0001-sdk-transition-shim.md). It is the ONLY place the SDK knows today's hub/wolfd differ from /v1:
 *
 *  (a) a legacy list answer (bare array, `{items}` without `next`, or `{wolves|threads|devices}`) becomes `{items, next: null}`;
 *  (b) a legacy error body (`{code, message, retryable, details}`) becomes the v1 error body;
 *  (c) `LEGACY` maps a v1 route to its legacy equivalent (other path, query, body or answer shape; a few routes take several calls);
 *  (d) a v1 route with no equivalent today is "unavailable": the call throws a typed `unavailable` error naming the owner feature.
 *
 * Every v1 response is strict (unknown keys fail), so each mapped entry reshapes the legacy answer until it passes the route schema.
 * Verified against packages/protocol/src/routes.ts (legacy ROUTES) and the hubd handlers; see the ADR for what is lossy.
 */
import { commandResultOf, EventsQuerySchema, ThreadSummarySchema, V1_COMPAT, matchesEventFilter, type V1Route } from "@wolfpack/protocol";
import { V1ClientError, type ErrorBody } from "./errors.js";

export interface LegacyArgs { path?: Record<string, string>; query?: Record<string, unknown>; body?: unknown }
export interface LegacyCall {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
  /** A raw (non-JSON) request body with its own headers (an attachment upload); sent as is, instead of `body`. */
  raw?: { body: BodyInit; headers: Record<string, string> };
  /** Adapt the legacy JSON answer to the v1 response shape (before the generic list fix and validation). */
  response?: (data: unknown, args: LegacyArgs) => unknown;
  /** Statuses besides 2xx whose body is the answer, not an error (a machine command: 409 not sent, 504 no answer). */
  accept?: readonly number[];
  /** Streams only: adapt or drop (return undefined) each parsed frame before it reaches the caller. */
  frame?: (event: unknown, args: LegacyArgs) => unknown;
}
/** Sends one legacy call and returns its parsed JSON answer (used by routes that take several legacy calls). */
export type Exec = (call: LegacyCall) => Promise<unknown>;
export type Outcome =
  | { call: LegacyCall }
  | { multi: (exec: Exec) => Promise<unknown> }
  | { unavailable: string; why?: string }
  | { invalid: string };
export type LegacyEntry = "direct" | Outcome | ((args: LegacyArgs) => Outcome);

const name = (s: string): { id: string; name: string } => ({ id: s, name: s });
const pick = (o: unknown, key: string): unknown[] => ((o as Record<string, unknown>)?.[key] as unknown[]) ?? [];
const rec = (o: unknown): Record<string, unknown> => (o && typeof o === "object" ? (o as Record<string, unknown>) : {});
const page = (items: unknown[]) => ({ items, next: null });
/** The hub answers {items, next} (decision 0106); a legacy hub answered {[key]: [...]}. Delete the legacy branch at F18. */
const pageOrLegacy = (d: unknown, key: string): unknown => (Array.isArray((d as { items?: unknown })?.items) ? d : page(pick(d, key)));
const ok = () => ({ ok: true });

/**
 * Put the pack's per-wolf budget into a memory settings view. wolfd answers `budget.value: null` (it has no pack.yaml);
 * the pack entry comes from GET /v1/wolves/:name. Mode `none` (the pack default) reads as null: no budget set. A pack
 * read that fails (an older hub, a wolf not in the pack) leaves the view as wolfd sent it: the budget is read-only context.
 * The caller's own abort and the client's timeout are not such failures: they are thrown.
 */
async function withPackBudget(view: unknown, exec: Exec, a: LegacyArgs): Promise<unknown> {
  let budget: Record<string, unknown> | null = null;
  try {
    const b = rec(rec(rec(await exec({ method: "GET", path: fill("/v1/wolves/:name", a.path) })).wolf).budget);
    if (Object.keys(b).length > 0 && b.mode !== "none") budget = b;
  } catch (e) {
    if ((e instanceof Error && e.name === "AbortError") || (e instanceof V1ClientError && e.code === "timeout")) throw e;
    return view;
  }
  return { ...rec(view), budget: { value: budget, source: "pack" } };
}
const unavailable = (owner: string, why?: string): Outcome => ({ unavailable: owner, ...(why ? { why } : {}) });

export function fill(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z]+)/g, (_, k: string) => encodeURIComponent(params[k] ?? ""));
}

interface SameOpts {
  /** Forward the v1 query (default: no, legacy routes do not take v1's limit/cursor). */
  query?: boolean;
  /** Forward the body (default yes); false drops it; a function reshapes it. */
  body?: false | ((b: unknown) => unknown);
  response?: LegacyCall["response"];
}
/** The legacy call at `method path` (params filled from the v1 path params). */
const same = (method: string, path: string, o: SameOpts = {}) => (a: LegacyArgs): Outcome => {
  const body = o.body === false || a.body === undefined ? undefined : o.body ? o.body(a.body) : a.body;
  return { call: { method, path: fill(path, a.path), ...(o.query && a.query ? { query: a.query } : {}), ...(body !== undefined ? { body } : {}), ...(o.response ? { response: o.response } : {}) } };
};

/** A legacy thread detail (or summary) as the v1 summary: protocol's own parse drops the transcript fields. */
const summary = (d: unknown): unknown => {
  const r = ThreadSummarySchema.safeParse(d);
  return r.success ? r.data : d;
};

/** Health: the v1 body is strict; services add fields of their own (workerd: wolves, kb, hub). */
const HEALTH_KEYS = ["ok", "version", "service", "host", "machine", "uptimeS", "lag", "hosts"];
const healthBody = (d: unknown): unknown => Object.fromEntries(Object.entries(rec(d)).filter(([k]) => HEALTH_KEYS.includes(k)));

/** Only the named query keys, when present (legacy routes take a few of v1's list/filter params and no cursor). */
const only = (a: LegacyArgs, ...keys: string[]): Record<string, unknown> | undefined => {
  const out = Object.fromEntries(keys.filter((k) => a.query?.[k] !== undefined).map((k) => [k, a.query![k]]));
  return Object.keys(out).length ? out : undefined;
};

/** Legacy events carry `domain` where v1 events carry `workspace`; `resync` always passes (the caller must refetch). */
export const eventFilter = (ev: unknown, a: LegacyArgs): unknown => {
  const e = rec(ev);
  if (e.type === "resync") return ev;
  // The live pack map frame is outside the typed filter: it arrives only when the caller asked for it (activity=1).
  if (e.type === "pack.activity") return a.query?.activity === "1" ? ev : undefined;
  const q = EventsQuerySchema.safeParse(a.query ?? {});
  if (!q.success) return ev;
  const workspace = typeof e.workspace === "string" ? e.workspace : typeof e.domain === "string" ? e.domain : undefined;
  return matchesEventFilter(q.data, { type: String(e.type), ...(workspace !== undefined ? { workspace } : {}) }) ? ev : undefined;
};

/** Per v1 route key (`METHOD /path`): how it reaches today's hub/wolfd. Every route in V1_ROUTES needs an entry. */
export const LEGACY: Record<string, LegacyEntry> = {
  "GET /healthz": same("GET", "/healthz", { response: healthBody }),
  // identity
  "POST /v1/pair": "direct",
  "GET /v1/tokens": same("GET", "/v1/tokens", { response: (d) => pageOrLegacy(d, "devices") }),
  "DELETE /v1/tokens/:id": "direct",
  "POST /v1/tokens/pairing-codes": "direct",
  // machines. The list is LOSSY: today's hub has no machine registry, so it is the distinct `machine` names in the pack inventory.
  "GET /v1/machines": "direct",
  "POST /v1/machines": unavailable("F12", "F5 built no machine create: a machine is added by patching the pack (PATCH /v1/pack); enrolment rides the machine channel"),
  "GET /v1/machines/:id": "direct",
  "PATCH /v1/machines/:id": "direct",
  "DELETE /v1/machines/:id": unavailable("F12", "F5 built no machine delete: a machine is removed by patching the pack"),
  // The hub answers 409 (not_sent_*) and 504 (timeout) with a CommandResponse body: a result the caller shows, not an error.
  "POST /v1/machines/:id/commands": (a) => ({ call: { method: "POST", path: fill("/v1/machines/:id/commands", a.path), ...(a.body !== undefined ? { body: a.body } : {}), accept: [409, 504], response: (d) => commandResultOf(d) } }),
  // LOSSY: the legacy route lists the machines' hello public keys, not named key slots; a machine with a key answers one `pubkey` entry plus `machineKey` (the key to seal to, its fingerprint and the unacknowledged-change flag).
  "GET /v1/machines/:id/keys": same("GET", "/v1/machines/keys", {
    response: (d, a) => {
      const id = a.path?.id ?? "";
      if (!Object.hasOwn(rec(rec(d).keys), id)) throw new V1ClientError("not_found", `no key for machine ${id}`, undefined, undefined, 404);
      const k = rec(rec(rec(d).keys)[id]);
      return { keys: [{ name: "pubkey", set: true }], machineKey: { publicKey: k.pubkey, fingerprint: k.fingerprint, changed: k.changed === true } };
    },
  }),
  "POST /v1/machines/:id/key/ack": "direct",
  // wolves
  "GET /v1/wolves": "direct", // hubd answers v1 rows in `items` (F5-10); `wolves` is the legacy array, left on the wire for the console until F17
  "POST /v1/wolves": "direct",
  "DELETE /v1/wolves/:name": "direct",
  "GET /v1/wolves/:name": "direct",
  "PATCH /v1/wolves/:name": "direct",
  "POST /v1/wolves/:name/retire": "direct",
  "POST /v1/wolves/:name/settings/restart": "direct",
  "GET /v1/wolves/:name/prompts": "direct",
  "PUT /v1/wolves/:name/prompts/:id": "direct",
  // wolfd's legacy resetPrompt is the same path and verb; its placeholder refusal (400 invalid_request, details.kind placeholder) passes through.
  "DELETE /v1/wolves/:name/prompts/:id": "direct",
  // workspaces
  // served by hubd since F6-4: v1 bodies and `items` pages, so every route is direct
  "GET /v1/workspaces": "direct",
  "POST /v1/workspaces": "direct",
  "GET /v1/workspaces/:id": "direct",
  "PATCH /v1/workspaces/:id": "direct",
  "DELETE /v1/workspaces/:id": "direct",
  "PUT /v1/workspaces/:id/shape": "direct",
  // work. Legacy GET /v1/work needs `domain` (v1 `workspace`) and has no stage/assignee/partOf filter or paging: those apply to the answer.
  "GET /v1/work": (a) => {
    const q = a.query ?? {};
    if (typeof q.workspace !== "string" && q.ids === undefined && q.partOf === undefined) return { invalid: "work.list needs `workspace`, `ids` or `partOf` against today's hub" };
    // The hub applies the filters; it has no paging, so `limit` and `cursor` (an offset) slice its answer here.
    const hubQuery: Record<string, unknown> = {};
    for (const [from, to] of [["workspace", "domain"], ["stage", "stage"], ["assignee", "assignee"], ["partOf", "partOf"], ["fields", "fields"], ["archived", "archived"], ["ids", "ids"]] as const) if (q[from] !== undefined) hubQuery[to] = q[from];
    const limit = q.limit === undefined ? undefined : Number(q.limit);
    const start = typeof q.cursor === "string" && /^\d+$/.test(q.cursor) ? Number(q.cursor) : 0;
    return { call: { method: "GET", path: "/v1/work", query: hubQuery, response: (d) => {
      // A reply without an items array must fail loudly: callers treat a missing list as "no items" and decide wrongly (graduation eligibility).
      if (!Array.isArray((d as { items?: unknown } | null)?.items)) throw new Error("Work API list reply has no items array");
      const items = pick(d, "items");
      if (limit === undefined) return page(items);
      return { items: items.slice(start, start + limit), next: start + limit < items.length ? String(start + limit) : null };
    } } };
  },
  // Legacy answers 201 `{id, item}`, takes one item per call (no array form).
  "POST /v1/work": (a) => Array.isArray(a.body)
    ? { invalid: "work.create takes one item against today's hub (no array form)" }
    : same("POST", "/v1/work", { response: (d) => ({ item: rec(d).item, ...(Array.isArray(rec(d).reassigned) ? { reassigned: rec(d).reassigned } : typeof rec(d).assignedTo === "string" ? { reassigned: [{ id: String(rec(rec(d).item).id), from: null, to: rec(d).assignedTo }] } : {}) }) })(a),
  "PATCH /v1/work": "direct", // F7-2: the batch is on the hub
  "GET /v1/work/:id": "direct",
  "PATCH /v1/work/:id": "direct",
  "DELETE /v1/work/:id": "direct",
  "GET /v1/work/:id/record": same("GET", "/v1/work/:id/record"),
  "POST /v1/work/:id/record": "direct",
  "GET /v1/work/:id/observations": "direct",
  "POST /v1/work/:id/observations": same("POST", "/v1/work/:id/observations", { query: true }),
  "POST /v1/work/:id/observations/flush": "direct",
  "PUT /v1/work/:id/hold": "direct",
  "DELETE /v1/work/:id/hold": "direct",
  // F7-9: the graduation job is on the hub
  "POST /v1/work/:id/graduation": "direct",
  "GET /v1/work/:id/graduation": "direct",
  "POST /v1/work/:id/graduation/preview": "direct",
  "GET /v1/work/:id/graduation/observations": "direct",
  "POST /v1/work/:id/graduation/confirm": "direct",
  "POST /v1/work/:id/requests": "direct",
  "GET /v1/work/requests": same("GET", "/v1/work/requests"),
  "POST /v1/work/requests/:rid/approve": "direct",
  "POST /v1/work/requests/:rid/reject": same("POST", "/v1/work/requests/:rid/reject", { body: false }),
  // threads
  // Native since F15: no `wolf` lists every wolf's threads (the hub relays to each online machine). The answer is `{threads, unavailable?}`; the wolves it could not ask are not part of the v1 page.
  "GET /v1/threads": (a) => ({ call: { method: "GET", path: "/v1/threads", ...(typeof a.query?.wolf === "string" ? { query: { wolf: a.query.wolf } } : {}), response: (d) => pageOrLegacy(d, "threads") } }),
  "POST /v1/threads": (a) => {
    const { wolf, ...rest } = rec(a.body);
    return { call: { method: "POST", path: "/v1/threads", query: { wolf: String(wolf) }, body: rest } };
  },
  // The detail is the thread with its transcript (ThreadDetailSchema); `limit` is the hub's own query.
  "GET /v1/threads/:id": same("GET", "/v1/threads/:id", { query: true }),
  // Native since F13 task 4 (ADR 0036): settings, close and reopen in one PATCH; the answer is the thread summary.
  "PATCH /v1/threads/:id": same("PATCH", "/v1/threads/:id", { response: summary }),
  "DELETE /v1/threads/:id": "direct",
  "GET /v1/threads/:id/focus": "direct",
  "PUT /v1/threads/:id/focus": "direct",
  "DELETE /v1/threads/:id/focus": "direct",
  "POST /v1/threads/:id/compact": "direct",
  "POST /v1/threads/:id/abort": same("POST", "/v1/threads/:id/abort", { body: false, response: ok }),
  // v1's submit body repeats the path's thread id; the legacy body does not have it.
  "POST /v1/threads/:id/submit": same("POST", "/v1/threads/:id/submit", { body: (b) => { const { threadId: _t, ...rest } = rec(b); return rest; } }),
  // LOSSY: the legacy ack (`started|steered|queued`) is dropped for v1's `{ok: true}`.
  "POST /v1/threads/:id/cards/:callId/answer": same("POST", "/v1/threads/:id/cards/:callId/answer", { response: ok }),
  "POST /v1/threads/:id/cards/:callId/skip": same("POST", "/v1/threads/:id/cards/:callId/skip", { body: false, response: ok }),
  // Paged-ask routes: the hub relays wolfd's own shapes, so v1 calls them as they are.
  "GET /v1/threads/:id/cards/:callId": "direct",
  "PUT /v1/threads/:id/cards/:callId/pages/:page/draft": "direct",
  "PUT /v1/threads/:id/cards/:callId/note": "direct",
  "POST /v1/threads/:id/cards/:callId/submit": "direct",
  "POST /v1/threads/:id/cards/:callId/questions/:qid/text": "direct",
  "GET /v1/threads/:id/stream": "direct",
  "GET /v1/threads/:id/children": same("GET", "/v1/threads/:id/children", { response: (d) => page(pick(d, "threads")) }),
  "GET /v1/threads/:id/context": "direct",
  // attachments (legacy uploads raw bytes per thread; no hub-level route)
  "POST /v1/attachments": unavailable("F15"),
  "GET /v1/attachments/:id": unavailable("F15"),
  // pack and presence (F5): served natively by hubd (presence: F5-5; the activity snapshot is GET /v1/activity/presence).
  "GET /v1/pack": "direct",
  "PUT /v1/pack": "direct",
  "PATCH /v1/pack": "direct",
  "GET /v1/presence": "direct",
  "GET /v1/pack/health": "direct",
  "GET /v1/models": "direct",
  "GET /v1/needs-you": "direct",
  "PUT /v1/presence/consoles/:id": "direct",
  // graph (F17b): the hub serves it natively
  "GET /v1/graph": "direct",
  // activity (work-wolfpack-Oc7PlBj): the hub serves both natively
  "GET /v1/activity/presence": "direct",
  "GET /v1/activity/history": same("GET", "/v1/activity/history", { query: true }),
  // kb
  "GET /v1/kb/entries/:id": "direct",
  "GET /v1/kb/graph": same("GET", "/v1/kb/graph", { query: true }),
  "GET /v1/kb/commits": same("GET", "/v1/kb/commits", { query: true }),
  // LOSSY: legacy match takes candidates {title, body}; one v1 text is both, and only the top matches' id and score are kept.
  "POST /v1/kb/search": "direct",
  "POST /v1/kb/match": (a) => {
    const b = rec(a.body);
    const text = String(b.text ?? "");
    return {
      call: {
        method: "POST", path: "/v1/kb/match",
        body: { candidates: [{ title: text.slice(0, 80), body: text, ...(typeof b.domain === "string" ? { domain: b.domain } : {}) }] },
        response: (d) => ({ matches: pick(pick(d, "results")[0], "matches").map((m) => ({ id: String(rec(m).id), score: Number(rec(m).score) })) }),
      },
    };
  },
  // LOSSY: legacy pages decisions by its own `before` cursor; only `domain` and `limit` are forwarded, `cursor` is dropped.
  "GET /v1/kb/activity": (a) => ({ call: { method: "GET", path: "/v1/kb/activity", ...(only(a, "domain", "limit") ? { query: only(a, "domain", "limit") } : {}) } }),
  // F8-7: the hub serves these routes itself, so the SDK talks to them directly.
  "POST /v1/kb/entries/retire": "direct",
  "POST /v1/kb/entries/move": "direct",
  "POST /v1/kb/entries/delete": "direct",
  "POST /v1/kb/entries/restore": "direct",
  "GET /v1/kb/entries/:id/history": "direct",
  "GET /v1/kb/settings": "direct",
  "PATCH /v1/kb/settings": "direct",
  "GET /v1/kb/curation/plan": "direct",
  "GET /v1/kb/domains": same("GET", "/v1/registry/domains", { response: (d) => page(pick(d, "domains").map((x) => name(String(rec(x).name)))) }),
  "GET /v1/kb/domains/:d": (a) => ({ call: { method: "GET", path: fill("/v1/registry/domains/:name", { name: a.path?.d ?? "" }), response: (d) => name(String(rec(rec(d).domain).name)) } }),
  "POST /v1/kb/admin/rebuild": same("POST", "/v1/admin/kb/rebuild/preview"),
  // memory and contributions. The typed contribution (protocol contribution.ts, decision 0081) is what the hub takes.
  // F9b-5: the hub serves the typed body itself, so the SDK posts it directly. The list is the hub's receipts (one item per contribution the KB decided on).
  // The hub answers {id, wolf, duplicate}; the v1 answer is the id alone.
  "POST /v1/contributions": same("POST", "/v1/contributions", { response: (d) => ({ id: String(rec(d).id) }) }),
  // LOSSY: a receipt carries more (decision, target or reason); the list keeps its id and workspace. `workspace` filters HERE, after the hub
  // paged (the hub has no such query), so a filtered page can be short or even empty while `next` is set: keep following `next` until it is null.
  // An older hub has no receipts route (404): that answers a typed `unavailable`, never a crash.
  "GET /v1/contributions": (a) => ({
    multi: async (exec) => {
      let d: unknown;
      try {
        d = await exec({ method: "GET", path: "/v1/contributions/receipts", ...(only(a, "limit", "cursor") ? { query: only(a, "limit", "cursor") } : {}) });
      } catch (e) {
        if (e instanceof V1ClientError && e.status === 404) throw new V1ClientError("unavailable", "this hub does not serve contribution receipts (GET /v1/contributions/receipts); update the hub", { owner: "F9b", route: "GET /v1/contributions" });
        throw e;
      }
      const ws = a.query && typeof a.query.workspace === "string" ? a.query.workspace : undefined;
      const items = pick(d, "receipts")
        .map((r) => ({ id: String(rec(r).id), ...(typeof rec(r).workspace === "string" ? { workspace: rec(r).workspace as string } : {}) }))
        .filter((r) => !ws || r.workspace === ws); // an old receipt with no workspace never matches a filter
      const next = rec(d).next;
      return { items, next: typeof next === "string" ? next : null };
    },
  }),
  "GET /v1/wolves/:name/memory/status": same("GET", "/v1/wolves/:name/memory"),
  // The v1 schema is not a page (protocol's MemoryTopicsSchema): the answer keeps its legacy shape plus an optional `next`. wolfd pages both reads from `limit` and `cursor` (F9a-5).
  "GET /v1/wolves/:name/memory/topics": (a) => ({ call: { method: "GET", path: fill("/v1/wolves/:name/memory/session-topics", a.path), ...(only(a, "limit", "cursor") ? { query: only(a, "limit", "cursor") } : {}) } }),
  "GET /v1/wolves/:name/memory/observations": (a) => ({ call: { method: "GET", path: fill("/v1/wolves/:name/memory/observations", a.path), ...(only(a, "limit", "cursor") ? { query: only(a, "limit", "cursor") } : {}) } }),
  // F9a: wolfd serves these, so the SDK talks to the v1 path directly (the plan pages its topic list with limit and cursor).
  // `budget` is the pack's (pack.yaml wolves.<name>.budget, F5), which wolfd cannot read: the shim overlays it from GET /v1/wolves/:name.
  "GET /v1/wolves/:name/memory/settings": (a) => ({
    multi: async (exec) => withPackBudget(await exec({ method: "GET", path: fill("/v1/wolves/:name/memory/settings", a.path) }), exec, a),
  }),
  "PATCH /v1/wolves/:name/memory/settings": (a) => ({
    multi: async (exec) => withPackBudget(await exec({ method: "PATCH", path: fill("/v1/wolves/:name/memory/settings", a.path), body: a.body }), exec, a),
  }),
  "GET /v1/wolves/:name/memory/plan": same("GET", "/v1/wolves/:name/memory/plan", { query: true }),
  "POST /v1/wolves/:name/memory/consolidate": "direct",
  "POST /v1/wolves/:name/memory/promote": "direct",
  // F17-7: wolfd serves both at the v1 path (the legacy route has the same path), and the hub relays them as is.
  "GET /v1/wolves/:name/memory/topics/:id": same("GET", "/v1/wolves/:name/memory/topics/:id", { query: true }),
  "PUT /v1/wolves/:name/memory/topics/:id/keep-local": "direct",
  // usage (F10)
  // hubd already serves the strict /v1/usage routes: the query (since, until, filters, by, limit, cursor) goes through as is.
  "GET /v1/usage": same("GET", "/v1/usage", { query: true }),
  "GET /v1/usage/stats": same("GET", "/v1/usage/stats", { query: true }),
  "POST /v1/usage": "direct",
  // events: today's hub ignores `types` and `workspace` (F4 adds them), so the shim filters each frame itself. Frames are the hub's legacy HubEvents.
  "GET /v1/events": (a) => ({ call: { method: "GET", path: "/v1/events", ...(a.query?.activity === "1" ? { query: { activity: "1" } } : {}), frame: eventFilter } }),
  // settings, prefs, updates
  "GET /v1/settings": "direct",
  "PATCH /v1/settings": unavailable("F12", "F5 built no settings write: pack-wide settings are pack.yaml (PATCH /v1/pack); hub settings stay read-only until the F12 settings view"),
  "GET /v1/prefs/:key": "direct",
  "PUT /v1/prefs/:key": "direct",
  "POST /v1/stt/token": "direct",
  "GET /v1/updates": "direct",
  "GET /v1/updates/notes": "direct",
};

/** Resolve a route to what to send. A route with no LEGACY entry is a bug in this table, not "unavailable". */
export function resolve(route: V1Route, args: LegacyArgs): Outcome {
  const key = `${route.method} ${route.path}`;
  const entry = LEGACY[key];
  if (entry === undefined) throw new Error(`transition table has no entry for ${key}`);
  if (entry === "direct") return { call: { method: route.method, path: fill(route.path, args.path), ...(args.body !== undefined ? { body: args.body } : {}) } };
  return typeof entry === "function" ? entry(args) : entry;
}

/** (a): a bare array or an `{items}` object without `next` is a one-page list. Anything else passes through. */
export function fixList(data: unknown): unknown {
  if (Array.isArray(data)) return page(data);
  if (data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items) && !("next" in data)) return { ...(data as object), next: null };
  return data;
}

/** (b): turn whatever the server sent into a v1 error body. A v1 envelope passes; a legacy `{code,message,details}` is mapped. */
export function normaliseError(status: number, data: unknown, requestId: string | null, headers: Record<string, string> = {}): ErrorBody {
  const o = (data && typeof data === "object" ? (data as Record<string, unknown>) : {}) as Record<string, unknown>;
  const env = (o.error && typeof o.error === "object" ? o.error : null) as Record<string, unknown> | null;
  if (env && typeof env.code === "string") {
    return { code: env.code, message: String(env.message ?? ""), ...(env.details ? { details: env.details as Record<string, unknown> } : {}), requestId: String(env.requestId ?? requestId ?? ""), ...(Object.keys(headers).length ? { headers } : {}) };
  }
  const legacyCode = typeof o.code === "string" ? o.code : "";
  const renamed = V1_COMPAT.find((c) => c.old === legacyCode)?.now;
  const byStatus: Record<number, string> = { 400: "invalid_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 409: "conflict", 412: "precondition_failed", 426: "version_mismatch", 429: "rate_limited", 503: "machine_offline", 504: "machine_timeout" };
  const known = ["invalid_request", "forbidden", "gate_required", "not_found", "assignee_busy", "conflict", "busy", "thread_closed", "not_ready", "rate_limited", "machine_offline", "machine_timeout", "version_mismatch", "not_configured"];
  const code = renamed ?? (known.includes(legacyCode) ? legacyCode : byStatus[status] ?? "server_error");
  const message = typeof o.message === "string" ? o.message : `HTTP ${status}`;
  return { code, message, ...(o.details && typeof o.details === "object" ? { details: o.details as Record<string, unknown> } : {}), ...(requestId ? { requestId } : {}), ...(Object.keys(headers).length ? { headers } : {}) };
}
