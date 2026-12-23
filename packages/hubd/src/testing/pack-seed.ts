/**
 * Test helper: seed a running hub's pack through the v1 routes (workspaces, machines, wolves and their roles), the way an owner console
 * does. Every pack write sends the current pack ETag as If-Match (none on a hub with no pack yet). Each call returns the Response, so a
 * test can assert the status; `must` throws on a non-2xx answer instead.
 */

/** The role a subscription gives a wolf (what the old registry `domains` list granted). */
const SUBSCRIBER_ROLE = "contributor";

export interface WolfSeed {
  /** The machine the wolf runs on (pack `machine`); none: the first machine whose link says hello with it adopts it. */
  host?: string;
  /** Workspaces the wolf is subscribed to, each with the contributor role. */
  domains?: string[];
  [field: string]: unknown;
}

export interface PackSeeder {
  workspace(name: string, extra?: Record<string, unknown>): Promise<Response>;
  machine(name: string, extra?: Record<string, unknown>): Promise<Response>;
  deleteMachine(name: string): Promise<Response>;
  wolf(name: string, seed?: WolfSeed): Promise<Response>;
  /** Make `domains` the wolf's whole subscription list: added ones get the contributor role, dropped ones lose theirs, kept ones keep their role. */
  subscribe(wolf: string, domains: string[]): Promise<Response>;
  /** Merge-patch the wolf's pack entry. */
  patchWolf(wolf: string, patch: Record<string, unknown>): Promise<Response>;
  retire(wolf: string): Promise<Response>;
  deleteWolf(wolf: string): Promise<Response>;
  /** GET /v1/machines `machines`, or the pack's wolves as `{ name, ...entry, host (its machine), domains (its role workspaces), status }`; empty with no pack. */
  list(section: "machines" | "wolves"): Promise<Array<Record<string, any>>>;
  /** Throws unless the response is 2xx (409 too when `okConflict`). */
  must(r: Response | Promise<Response>, what: string, okConflict?: boolean): Promise<Response>;
}

export function packSeeder(url: string, headers: Record<string, string>): PackSeeder {
  const call = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    fetch(url + path, {
      method,
      headers: { "Content-Type": "application/json", ...headers, ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const ifMatch = async (): Promise<Record<string, string>> => {
    const tag = (await call("GET", "/v1/pack")).headers.get("etag");
    return tag ? { "If-Match": tag } : {};
  };
  const write = async (method: string, path: string, body?: unknown) => call(method, path, body, await ifMatch());
  const rolesOf = async (wolf: string): Promise<Record<string, string>> => {
    const r = await call("GET", `/v1/wolves/${encodeURIComponent(wolf)}`);
    return r.ok ? (((await r.json()) as { wolf?: { roles?: Record<string, string> } }).wolf?.roles ?? {}) : {};
  };
  const s: PackSeeder = {
    workspace: (name, extra = {}) => call("POST", "/v1/workspaces", { name, ...extra }),
    machine: (name, extra = {}) => write("POST", "/v1/machines", { name, ...extra }),
    deleteMachine: (name) => write("DELETE", `/v1/machines/${encodeURIComponent(name)}`),
    wolf: (name, { host, domains, ...rest } = {}) =>
      write("POST", "/v1/wolves", {
        name,
        ...(host ? { machine: host } : {}),
        ...(domains?.length ? { roles: Object.fromEntries(domains.map((d) => [d, SUBSCRIBER_ROLE])) } : {}),
        ...rest,
      }),
    async subscribe(wolf, domains) {
      const cur = await rolesOf(wolf);
      const roles: Record<string, string | null> = {};
      for (const d of Object.keys(cur)) if (!domains.includes(d)) roles[d] = null;
      for (const d of domains) if (!Object.hasOwn(cur, d)) roles[d] = SUBSCRIBER_ROLE;
      return s.patchWolf(wolf, { roles });
    },
    patchWolf: (wolf, patch) => write("PATCH", `/v1/wolves/${encodeURIComponent(wolf)}`, patch),
    retire: (wolf) => write("POST", `/v1/wolves/${encodeURIComponent(wolf)}/retire`),
    deleteWolf: (wolf) => write("DELETE", `/v1/wolves/${encodeURIComponent(wolf)}`),
    async list(section) {
      if (section === "machines") {
        const r = await call("GET", "/v1/machines");
        if (r.status === 404) return [];
        if (!r.ok) throw new Error(`GET /v1/machines: ${r.status}`);
        return ((await r.json()) as { machines: Array<Record<string, any>> }).machines;
      }
      // GET /v1/wolves is the live roster (presence as status, retired wolves left out); the pack has every entry with its roles.
      const r = await call("GET", "/v1/pack");
      if (r.status === 404) return [];
      if (!r.ok) throw new Error(`GET /v1/pack: ${r.status}`);
      const wolves = ((await r.json()) as { pack: { wolves?: Record<string, Record<string, any>> } }).pack.wolves ?? {};
      return Object.entries(wolves).map(([name, w]) => ({ name, ...w, host: w.machine, domains: Object.keys(w.roles ?? {}), status: w.status ?? "active" }));
    },
    async must(r, what, okConflict = false) {
      const res = await r;
      if (!res.ok && !(okConflict && res.status === 409)) throw new Error(`${what}: ${res.status} ${await res.text()}`);
      return res;
    },
  };
  return s;
}
