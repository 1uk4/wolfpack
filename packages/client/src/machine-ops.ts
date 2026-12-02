/**
 * `status` and `logs` (with follow) for machines and wolves (work-wolfpack-dTOU1ga, design 07-cli §4).
 *
 * TRANSITION CODE, removed at F12 (logs move to the channel). Today a machine's logs and a wolf's status reach the caller by one of two
 * transports, and the SDK picks, never the caller (see `pickTransport`):
 *   agent: the client was given a direct agent (`agents[machine]`): `GET /logs/:target?lines=N`, `GET /wolves` on the host, X-API-Key.
 *   hub:   otherwise through the hub: the `logs.fetch` machine command (`POST /v1/machines/:id/commands`, the synchronous legacy
 *          route, answers 200/409/504 with a CommandResponse) and `GET /v1/wolves` for status.
 * Both transports return the same values and throw the same V1ClientError codes; nothing in a result says which one ran.
 *
 * Follow is POLLING on both transports: the only primitive is a tail of N lines. Each poll's tail is compared with the previous one and
 * only the lines after their longest overlap are yielded. Limits: a line repeated verbatim across a poll boundary can be dropped when
 * the whole window is identical repeats; more than `window` new lines between two polls lose the oldest of them; there is no timestamp
 * cursor because logs.fetch returns bare lines. `window` defaults to 200 (the command's default; max 1000).
 */
import { COMMAND_LOGS_DEFAULT_LINES, COMMAND_LOGS_MAX_LINES, type CommandResponse } from "@wolfpack/protocol";
import { buildHeaders, resolveClientId } from "./headers.js";
import { V1ClientError, errorFromBody } from "./v1/errors.js";
import { legacyAgentHeaders } from "./v1/transition.js";

export interface AgentTarget { baseUrl: string; apiKey: string }
export interface MachineOpsOptions {
  /** The hub's origin and token; every machine without a direct agent goes through it. */
  hub?: { baseUrl: string; token?: string };
  /** Direct per-host agents by machine name. A machine listed here uses its agent. */
  agents?: Record<string, AgentTarget>;
  client?: string;
  fetch?: typeof fetch;
  /** Ms between follow polls. Default 1000. */
  pollMs?: number;
}
export interface StatusArgs { machine?: string; wolf?: string }
/** A wolf's state as the pack shows it; the agent's `active` maps to online/offline. */
export interface WolfState { name: string; state: "online" | "offline" | "busy" }
export interface StatusResult { wolves: WolfState[] }
export interface LogsArgs {
  machine: string;
  /** A machine service (hubd, workerd, ...) or a wolf's log source; `wolf` is the same thing under its other name. */
  service?: string;
  wolf?: string;
  /** Tail size, 1..1000. Default 200. */
  lines?: number;
  /** Keep yielding new lines until the signal aborts or the iterator is returned. */
  follow?: boolean;
}
export interface MachineCallOptions { signal?: AbortSignal }

/** The one rule: a direct agent for the machine, else the hub. */
export function pickTransport(machine: string | undefined, agents: Record<string, AgentTarget> | undefined): "agent" | "hub" {
  return machine !== undefined && agents !== undefined && Object.hasOwn(agents, machine) ? "agent" : "hub";
}

/** Lines of `next` that come after its longest prefix equal to a suffix of `prev` (the overlap of two tails). */
function fresh(prev: string[], next: string[]): string[] {
  for (let k = Math.min(prev.length, next.length); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k && same; i++) same = prev[prev.length - k + i] === next[i];
    if (same) return next.slice(k);
  }
  return next;
}

const CODE_BY_RESULT: Record<string, string> = {
  not_sent_offline: "machine_offline",
  timeout: "machine_timeout",
  not_sent_unsupported: "unavailable",
  unknown_service: "not_found",
  not_found: "not_found",
};
const CODE_BY_STATUS: Record<number, string> = { 400: "invalid_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 429: "rate_limited", 503: "machine_offline", 504: "machine_timeout" };
const rec = (o: unknown): Record<string, unknown> => (o && typeof o === "object" ? (o as Record<string, unknown>) : {});

export function createMachineOps(opts: MachineOpsOptions) {
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const clientId = resolveClientId(opts.client);
  const base = (u: string) => u.replace(/\/+$/, "");

  async function send(url: string, init: { method: string; headers: Record<string, string>; body?: unknown }, signal?: AbortSignal, passStatus: number[] = []): Promise<{ status: number; body: unknown }> {
    const res = await doFetch(url, { method: init.method, headers: init.headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}), ...(signal ? { signal } : {}) });
    let body: unknown;
    try { body = await res.json(); } catch { body = undefined; }
    if (!res.ok && !passStatus.includes(res.status)) {
      const b = rec(body);
      const e = rec(b.error);
      const code = typeof e.code === "string" ? e.code : typeof b.code === "string" ? b.code : (CODE_BY_STATUS[res.status] ?? "server_error");
      const message = typeof e.message === "string" ? e.message : typeof b.message === "string" ? b.message : typeof b.error === "string" ? b.error : `HTTP ${res.status}`;
      throw errorFromBody(res.status, { code, message: message.slice(0, 500) });
    }
    return { status: res.status, body };
  }

  const hubHeaders = (own: Record<string, string> = {}) => buildHeaders(opts.hub?.token, clientId, own);
  const hubBase = (): string => {
    if (!opts.hub) throw new V1ClientError("invalid_local", "no hub and no direct agent for this machine");
    return base(opts.hub.baseUrl);
  };
  // The agent has its own auth scheme (see legacyAgentHeaders), plus the standard client headers.
  const agentHeaders = (a: AgentTarget, own: Record<string, string> = {}) => buildHeaders(undefined, clientId, { ...own, ...legacyAgentHeaders(a.apiKey) });

  async function tail(args: LogsArgs, n: number, signal?: AbortSignal): Promise<string[]> {
    const target = args.service ?? args.wolf;
    if (!target) throw new V1ClientError("invalid_local", "logs needs a service or a wolf");
    const agent = pickTransport(args.machine, opts.agents) === "agent" ? opts.agents![args.machine]! : undefined;
    if (agent) {
      const r = await send(`${base(agent.baseUrl)}/logs/${encodeURIComponent(target)}?lines=${n}`, { method: "GET", headers: agentHeaders(agent) }, signal);
      const lines = rec(r.body).lines;
      if (!Array.isArray(lines)) throw new V1ClientError("bad_response", "agent logs answer has no lines");
      return lines.map(String);
    }
    const r = await send(`${hubBase()}/v1/machines/${encodeURIComponent(args.machine)}/commands`, { method: "POST", headers: hubHeaders({ "Content-Type": "application/json" }), body: { kind: "logs.fetch", args: { service: target, lines: n } } }, signal, [409, 504]);
    const cr = r.body as CommandResponse;
    if (typeof cr?.ok !== "boolean") throw new V1ClientError("bad_response", "machine command answer is not a CommandResponse", undefined, undefined, r.status);
    if (!cr.ok) throw errorFromBody(r.status === 200 ? 502 : r.status, { code: CODE_BY_RESULT[cr.code ?? ""] ?? "server_error", message: (cr.message ?? cr.code ?? "command failed").slice(0, 500) });
    const lines = rec(cr.data).lines;
    if (!Array.isArray(lines)) throw new V1ClientError("bad_response", "logs.fetch answer has no lines");
    return lines.map(String);
  }

  const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((done) => {
    const t = setTimeout(done, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); done(); }, { once: true });
  });

  return {
    /** Wolf states on a machine (or the whole pack through the hub when no machine is given). A named wolf that is not there is `not_found`. */
    async status(args: StatusArgs = {}, o: MachineCallOptions = {}): Promise<StatusResult> {
      let wolves: WolfState[];
      const agent = pickTransport(args.machine, opts.agents) === "agent" ? opts.agents![args.machine!]! : undefined;
      if (agent) {
        const r = await send(`${base(agent.baseUrl)}/wolves`, { method: "GET", headers: agentHeaders(agent) }, o.signal);
        wolves = (rec(r.body).wolves as unknown[] ?? []).map((w) => ({ name: String(rec(w).name), state: rec(w).active ? "online" : "offline" }));
      } else {
        const r = await send(`${hubBase()}/v1/wolves`, { method: "GET", headers: hubHeaders() }, o.signal);
        wolves = (rec(r.body).wolves as unknown[] ?? [])
          .filter((w) => args.machine === undefined || rec(w).host === args.machine)
          .map((w) => ({ name: String(rec(w).name), state: rec(w).status as WolfState["state"] }));
      }
      if (args.wolf !== undefined) {
        wolves = wolves.filter((w) => w.name === args.wolf);
        if (!wolves.length) throw new V1ClientError("not_found", `no wolf ${args.wolf}${args.machine ? ` on ${args.machine}` : ""}`);
      }
      return { wolves };
    },

    /** The tail of a log as lines; with `follow`, then every new line until `signal` aborts or the iterator is returned. */
    async *logs(args: LogsArgs, o: MachineCallOptions = {}): AsyncGenerator<string> {
      const n = Math.min(COMMAND_LOGS_MAX_LINES, Math.max(1, args.lines ?? COMMAND_LOGS_DEFAULT_LINES));
      let prev = await tail(args, n, o.signal);
      yield* prev;
      if (!args.follow) return;
      const window = Math.max(n, COMMAND_LOGS_DEFAULT_LINES);
      const every = opts.pollMs ?? 1000;
      for (;;) {
        await sleep(every, o.signal);
        if (o.signal?.aborted) return;
        let next: string[];
        try { next = await tail(args, window, o.signal); } catch (e) {
          if (o.signal?.aborted) return;
          throw e;
        }
        yield* fresh(prev, next);
        prev = next;
        if (o.signal?.aborted) return;
      }
    },
  };
}
export type MachineOps = ReturnType<typeof createMachineOps>;
