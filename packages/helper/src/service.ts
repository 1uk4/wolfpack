import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { GatewayError } from "@wolfpack/gateway";
import { ConnectionIdSchema, ConnectionKindSchema, type HelperRefusalCode, ServiceOriginSchema } from "@wolfpack/protocol";
import type { HelperAckBody, HelperAskBody, HelperCatalogueBody, HelperStatusBody } from "@wolfpack/protocol/helper-link";
import {
  HELPER_INPUT_SCHEMA_MAX_BYTES,
  HELPER_TOOLS_PAGE_MAX,
  HelperRequestSchema,
  HelperResultSchema,
  HelperToolRecordSchema,
} from "@wolfpack/protocol/helper-socket";
import { AskUnsure, createAsks, filingRefusal, isArgsObject } from "./asks.js";
import { CallFailed, type Connection, type Listing, ListTooLarge, ResultTooLarge, type ServiceBackend, type ServiceTool } from "./backend.js";
import { catalogueBody, descriptionOf } from "./catalogue.js";
import { type ListLimits, listTurns, TooBusy } from "./list-turns.js";
import type { List } from "./list-reply.js";
import type { Config } from "./config.js";
import { createLog, type Entry } from "./log.js";
import { ackOf, closeDropped, full, prune, record } from "./outcomes.js";
import { codeOf, REFUSAL } from "./refusal.js";
import { boundTo, type Loaded, makeSpare, saveState, settle, type State, statementOf } from "./state.js";
import { canonicalJson, HashSchema, IdSchema, keyCodeOf, sameList, ServiceSchema, UserSchema } from "./statement.js";
import {
  approve,
  declareReplaced,
  disconnectLocally,
  judge,
  ownStatement,
  readsMarked,
  sameKey,
  servicesInEffect,
  sha256Of,
  type Signed,
  type SignedChange,
  stateHashOf,
  waitingMarked,
  wolvesOf,
} from "./verify.js";

const CALL_TIMEOUT = 60_000;
const MAX_CALLS = 8;
// Over all users: each answer may hold up to the response cap.
const MAX_CALLS_ALL = 16;
// Measured under the unit's 200 MB with the gateway's largest lists; the wait outlasts one listing and its closing.
const LIST_LIMITS: ListLimits = { atOnce: 2, waitMs: 15_000, listMs: 10_000 };
const MAX_REPLY_BYTES = 1024 * 1024;
const MAX_ORIGIN_CHARS = 300;

const CHANGED = "rules changed, try again";
type ListFailure = Extract<HelperCatalogueBody, { failed: unknown }>["failed"];
const CATALOGUE_CODES: Record<string, ListFailure> = { "tool list too large": "too_large", "too busy": "busy" };

const RequestSchema = z.union([
  HelperRequestSchema,
  z.strictObject({ op: z.literal("apply"), statement: z.string(), signature: z.string(), sealed: z.string().optional() }),
]);

const RootRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({ op: z.literal("approve"), changeId: IdSchema, sha256: HashSchema, stateHash: HashSchema, inWolfFiles: z.boolean().optional() }),
  z.strictObject({ op: z.literal("reject"), changeId: IdSchema }),
  z.strictObject({ op: z.literal("disconnect"), user: UserSchema, service: ServiceSchema }),
  z.strictObject({ op: z.literal("replaced"), user: UserSchema, service: ServiceSchema, stateHash: HashSchema }),
]);

export type Caller = { operator: true } | { operator: false; user: string } | { root: true };

export type Reply = { ok: true; [field: string]: unknown } | { ok: false; error: string; unsure?: true };

export interface ServiceOptions {
  config: Config;
  loaded: Loaded;
  stateDir: string;
  backend: ServiceBackend;
  log: (line: string) => void;
  callTimeoutMs?: number;
  listLimits?: ListLimits;
  spare?: boolean;
  /** Users who got no socket. The caller fills it while it opens them. */
  noSocket?: string[];
  reload?: () => Config;
  putAsk?: (body: HelperAskBody) => Promise<number | undefined>;
}

/** The change ID a statement names, whether or not it can be trusted: enough to answer the hub that sent it. */
function claimedId(statement: string): string | undefined {
  try {
    return IdSchema.parse((JSON.parse(statement) as { changeId?: unknown }).changeId);
  } catch {
    return undefined;
  }
}

type Ready = Extract<Loaded, { ok: true }>;
type About = Omit<Entry, "outcome" | "reason">;

/** The words for a lookup or list that failed: fixed ones, never the backend's. */
const whyNot = (error: unknown) => (error instanceof TooBusy || error instanceof ListTooLarge ? error.message : undefined);

function originOf(address: string): string {
  const { origin, protocol } = new URL(address);
  // Never cut: the start of a long host name can read as another host.
  const fits = origin.length <= MAX_ORIGIN_CHARS && ServiceOriginSchema.safeParse(origin).success;
  return fits ? origin : `${protocol}//too-long.invalid`;
}

export function createService({
  config,
  loaded,
  stateDir,
  backend,
  log,
  callTimeoutMs = CALL_TIMEOUT,
  listLimits = LIST_LIMITS,
  spare = true,
  noSocket = [],
  reload,
  putAsk = async () => undefined,
}: ServiceOptions) {
  let current = loaded;
  let hasSpare = spare;
  let applying: Promise<unknown> = Promise.resolve();

  const note = createLog(log);

  const refused = (about: About, error: string): Reply => {
    note({ ...about, outcome: "refused", reason: error });
    return { ok: false, error };
  };

  const status = (caller: Exclude<Caller, { root: true }>): Reply => {
    const base = current.ok ? { ok: true as const, ready: true } : { ok: true as const, ready: false, reason: current.reason };
    if (!caller.operator) return { ...base, user: caller.user };
    const detail = current.ok
      ? {
          version: current.state.version,
          publicKey: current.publicKey,
          waiting: settle(current.state, boundTo(config), Date.now()).waiting.length,
          localDisconnects: current.state.localDisconnects,
        }
      : {};
    const missing = { ...(hasSpare ? {} : { spare: "missing" }), ...(noSocket.length ? { noSocket } : {}) };
    return { ...base, hostId: config.hostId, helperId: config.helperId, ...detail, ...missing };
  };

  const servicesOf = (state: State, user: string) => state.users.find((u) => u.user === user)?.services ?? [];

  const blocked = (state: State, user: string, service: string, tool: string): boolean => {
    const connection = servicesOf(state, user).find((s) => s.service === service)?.connection;
    const names = [service, connection?.kind, connection && new URL(connection.address).origin];
    return state.blocks.some((b) => names.includes(b.service) && (b.tool === undefined || b.tool === tool));
  };

  const unusable = (state: State, user: string): string | undefined => {
    const stored = state.users.find((u) => u.user === user);
    return stored && !sameList(stored.wolves, wolvesOf(config, user) ?? []) ? "wolves on this user changed" : undefined;
  };

  const list = (user: string): Reply => {
    const reason = current.ok ? unusable(current.state, user) : current.reason;
    if (!current.ok || reason !== undefined) return refused({ user, op: "list" }, reason!);
    const { state } = current;
    const reply = {
      ok: true as const,
      services: servicesOf(state, user).map(({ service, connection, rules }) => ({
        service,
        kind: connection.kind,
        origin: originOf(connection.address),
        connected: true,
        tools: rules.map((r) => ({ tool: r.tool, mode: connection.kind === "google" || blocked(state, user, service, r.tool) ? "off" : r.mode })),
      })),
    };
    return Buffer.byteLength(JSON.stringify(reply)) > MAX_REPLY_BYTES ? refused({ user, op: "list" }, "list too large") : reply;
  };

  const permission = (user: string, service: string, tool: string, wanted: "allow" | "ask" = "allow") => {
    if (!current.ok) return { error: current.reason, service: undefined, tool: undefined };
    const { state } = current;
    const entry = servicesOf(state, user).find((s) => s.service === service);
    const rule = entry?.rules.find((r) => r.tool === tool);
    const known = { service: entry && service, tool: rule && tool };
    const reason = unusable(state, user);
    if (reason !== undefined) return { ...known, error: reason };
    if (entry?.connection.kind === "google") return { ...known, error: REFUSAL.unsupported };
    if (blocked(state, user, service, tool)) return { ...known, error: "blocked" };
    if (!entry || !rule || rule.mode === "off") return { ...known, error: "off" };
    if (rule.mode !== wanted) return { ...known, error: wanted === "allow" ? "needs approval" : "this tool needs no approval" };
    return { ...known, error: undefined, connection: entry.connection, definition: rule.definition };
  };

  const running = new Map<string, number>();
  const unfinished = new Set<{ user: string; service: string; tool: string; callId?: string | undefined }>();
  let stopped = false;
  const listing = listTurns(listLimits);

  /** What is under way, each with whether the state saved now still allows it. */
  const open = new Set<{ still: () => boolean; revoked: AbortController }>();
  const revoke = () => {
    for (const { still, revoked } of open) if (!still()) revoked.abort();
  };

  type Hold = (closing: Promise<unknown> | undefined) => void;
  let calls = 0;
  /** A user's first call needs a free place; more leave one for every other user without a call. */
  const placeFor = (user: string) => {
    if (calls >= MAX_CALLS_ALL) return false;
    if (!calling.get(user)) return true;
    const idle = config.wolves.filter((w) => w.user !== user && !calling.get(w.user)).length;
    return calls + idle < MAX_CALLS_ALL;
  };
  const calling = new Map<string, number>();
  const count = (user: string, by: number) => {
    calls += by;
    calling.set(user, (calling.get(user) ?? 0) + by);
  };

  /** The slot is free once `work` and what it handed to `hold` have settled; the reply doesn't wait for the latter. */
  const inSlot = <T>(user: string, still: () => boolean, work: (signal: AbortSignal, hold: Hold) => Promise<T>, freed = () => {}) => {
    const count = running.get(user) ?? 0;
    if (count >= MAX_CALLS) return undefined;
    running.set(user, count + 1);
    const held = { still, revoked: new AbortController() };
    open.add(held);
    const release = () => {
      open.delete(held);
      running.set(user, running.get(user)! - 1);
      freed();
    };
    const abort = new AbortController();
    const expired = new Promise<never>((_, reject) => abort.signal.addEventListener("abort", () => reject(new Error("timeout"))));
    const timer = setTimeout(() => abort.abort(), callTimeoutMs);
    const closing: unknown[] = [];
    const working = work(AbortSignal.any([abort.signal, held.revoked.signal]), (c) => void closing.push(c));
    void working.finally(() => Promise.allSettled(closing)).then(release, release);
    return { signal: abort.signal, revoked: held.revoked.signal, done: Promise.race([working, expired]).finally(() => clearTimeout(timer)) };
  };

  const drifted = new Map<string, Record<string, string>>();
  const noteDefinition = (user: string, service: string, tool: string, definition: string) => {
    const name = `${user} ${service}`;
    drifted.set(name, { ...drifted.get(name), [tool]: definition });
  };

  const connectionOf = (user: string, service: string) => {
    if (!current.ok) return { error: current.reason };
    const error = unusable(current.state, user);
    if (error !== undefined) return { error };
    const entry = servicesOf(current.state, user).find((s) => s.service === service);
    if (!entry) return { error: REFUSAL.notConnected };
    if (entry.connection.kind === "google") return { error: REFUSAL.unsupported };
    return { error: undefined, entry, state: current.state };
  };

  /** Why nothing of this service may be read, not even by its owner: the key is not sent. */
  const shut = (user: string, service: string): string | undefined => {
    const found = connectionOf(user, service);
    if (found.error !== undefined) return found.error;
    return blocked(found.state, user, service, "") ? "blocked" : undefined;
  };

  const barred = (user: string, service: string): string | undefined => {
    const found = connectionOf(user, service);
    const closed = shut(user, service);
    if (found.error !== undefined || closed !== undefined) return closed;
    const { state, entry } = found;
    return entry.rules.some((r) => r.mode !== "off" && !blocked(state, user, service, r.tool)) ? undefined : "off";
  };

  const listed = async (
    user: string,
    service: string,
    bar: (user: string, service: string) => string | undefined,
    // The hub's lists have a place of their own, ahead of the same user's lookups, so that calls cannot crowd them out.
    forHub = false,
  ): Promise<{ error: string } | { error: undefined; listing: Listing; granted: ReturnType<typeof connectionOf> }> => {
    const before = connectionOf(user, service);
    if (before.error !== undefined) return { error: before.error };
    const closed = bar(user, service);
    if (closed !== undefined) return { error: closed };
    const unchanged = () => {
      const now = connectionOf(user, service);
      return now.error === undefined && !bar(user, service) && canonicalJson(now.entry.connection) === canonicalJson(before.entry.connection);
    };
    const slot = inSlot(forHub ? `hub ${user}` : user, unchanged, async (signal, hold) => {
      const found = await listing(user, signal, (limited) => backend.list({ ...before.entry.connection, service }, limited), forHub);
      hold(found.done?.());
      return found;
    });
    if (!slot) return { error: "busy" };
    let found: Listing;
    try {
      found = await slot.done;
    } catch (error) {
      if (slot.revoked.aborted) return { error: connectionOf(user, service).error ?? bar(user, service) ?? CHANGED };
      return { error: whyNot(error) ?? "service call failed" };
    }
    const granted = connectionOf(user, service);
    if (granted.error !== undefined) return { error: granted.error };
    if (!unchanged()) return { error: bar(user, service) ?? CHANGED };
    return { error: undefined, listing: found, granted };
  };

  const toolsOf = async (user: string, service: string, tool: string | undefined, from = 0): Promise<Reply> => {
    const found = await listed(user, service, barred);
    if (found.error !== undefined) return refused({ user, op: "tools" }, found.error);
    const { entry, state } = found.granted as Extract<ReturnType<typeof connectionOf>, { error: undefined }>;
    const all = found.listing.tools.flatMap((t) => {
      if (tool !== undefined && t.name !== tool) return [];
      const rule = entry.rules.find((r) => r.tool === t.name);
      const schema = tool === undefined ? undefined : t.definition.inputSchema;
      const fits = schema !== undefined && Buffer.byteLength(JSON.stringify(schema)) <= HELPER_INPUT_SCHEMA_MAX_BYTES;
      const record = HelperToolRecordSchema.safeParse({
        tool: t.name,
        mode: !rule || blocked(state, user, service, t.name) ? "off" : rule.mode,
        ...(rule && rule.mode !== "off" && rule.definition !== t.hash ? { changed: true } : {}),
        definition: t.hash,
        description: descriptionOf(t),
        ...(fits ? { inputSchema: schema } : {}),
      });
      return record.success ? [record.data] : [];
    });
    const next = from + HELPER_TOOLS_PAGE_MAX;
    return { ok: true, tools: all.slice(from, next), ...(next < all.length ? { next } : {}) };
  };

  const catalogue = async (user: string, service: string): Promise<HelperCatalogueBody | { failed: ListFailure } | undefined> => {
    const found = await listed(user, service, shut, true);
    if (found.error !== undefined) {
      const failed = found.error === "service call failed" ? "not_reachable" : CATALOGUE_CODES[found.error];
      if (!failed) return undefined;
      note({ user, op: "catalogue", service, outcome: "failed", reason: failed });
      return { failed };
    }
    const { entry } = found.granted as Extract<ReturnType<typeof connectionOf>, { error: undefined }>;
    const ruled = new Set(entry.rules.filter((r) => r.mode !== "off").map((r) => r.tool));
    return catalogueBody({ user, service, capturedAt: new Date().toISOString() }, found.listing, ruled);
  };

  const call = async (user: string, service: string, tool: string, args: unknown): Promise<Reply> => {
    const granted = permission(user, service, tool);
    const refuse = (error: string) => refused({ user, op: "call", service: granted.service, tool: granted.tool }, error);
    if (granted.error !== undefined) return refuse(granted.error);
    if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) return refuse(REFUSAL.badRequest);
    const about: { user: string; service: string; tool: string; callId?: string | undefined } = { user, service, tool };
    let ran = false;
    const unchanged = (now: { definition?: string | undefined; connection?: unknown }) =>
      now.definition === granted.definition && canonicalJson(now.connection) === canonicalJson(granted.connection);
    const stillGranted = () => {
      const now = permission(user, service, tool);
      return now.error === undefined && unchanged(now);
    };
    if (!placeFor(user)) return refuse("busy");
    const slot = inSlot(
      user,
      stillGranted,
      async (signal, hold) => {
        const found = await listing(user, signal, (limited) => backend.tool({ ...granted.connection, service }, tool, limited));
        try {
          signal.throwIfAborted();
          if (found?.definition === undefined) return { refused: "tool not available" };
          if (found.definition !== granted.definition) {
            noteDefinition(user, service, tool, found.definition);
            return { refused: "tool definition changed" };
          }
          const now = permission(user, service, tool);
          if (now.error !== undefined) return { refused: now.error };
          if (!unchanged(now)) return { refused: CHANGED };
          if (stopped) return { refused: "helper is stopping" };
          ran = true;
          unfinished.add(about);
          about.callId = note.start(user, service, tool);
          return { result: await found.run(args, signal) };
        } finally {
          hold(found?.done?.());
        }
      },
      () => count(user, -1),
    );
    if (!slot) return refuse("busy");
    count(user, 1);
    try {
      const done = await slot.done;
      if (done.refused !== undefined) return refuse(done.refused);
      note({ ...about, op: "call", ran, outcome: "ok" });
      return { ok: true, result: done.result };
    } catch (error) {
      const notSent = !ran || (error instanceof CallFailed && !error.sent);
      if (notSent && slot.revoked.aborted) return refuse(permission(user, service, tool).error ?? CHANGED);
      const why = ran ? undefined : whyNot(error);
      if (why !== undefined) return refuse(why);
      // The backend's message is dropped: it may quote the key or the arguments.
      const reason = error instanceof ResultTooLarge ? error.message : "service call failed";
      note({ ...about, op: "call", ran, outcome: slot.signal.aborted ? "timed out" : "failed", reason });
      return { ok: false, error: reason, ...(notSent ? {} : { unsure: true as const }) };
    } finally {
      unfinished.delete(about);
    }
  };

  const askable = (user: string, service: string, tool: string) => {
    const granted = permission(user, service, tool, "ask");
    if (granted.error !== undefined) return granted;
    const { kind, sealedSha256 } = granted.connection!;
    const bound = sealedSha256 !== undefined && ConnectionIdSchema.safeParse(service).success && ConnectionKindSchema.safeParse(kind).success;
    return bound ? granted : { ...granted, error: REFUSAL.unsupported };
  };

  interface Scope {
    generation: string;
    asked?: { tool: string; definition: string | undefined };
    seen: { why?: string };
    sessions: WeakMap<AbortSignal, ServiceTool>;
    done: (() => Promise<void>)[];
  }
  const scopes = new AsyncLocalStorage<Scope>();

  const asks = createAsks({
    config,
    stateDir,
    state: () => (current.ok ? current.state : undefined),
    ready: () => current.ok && !stopped,
    stale: (user, ask) => {
      const now = askable(user, ask.service, ask.tool);
      return (
        now.error !== undefined ||
        now.definition !== ask.definition ||
        now.connection!.sealedSha256 !== ask.keyGeneration ||
        now.connection!.address !== ask.address
      );
    },
    useApproval: (id) => {
      if (!current.ok) return false;
      const approvals = (current.state.approvals ?? []).filter((a) => a.id !== id);
      return !save({ user: undefined, op: "approval" }, current, { ...current.state, approvals }, false, undefined, true);
    },
    inTurn: (act) => inTurn(act),
    reserve: (user) => {
      const under = running.get(user) ?? 0;
      if (under >= MAX_CALLS || !placeFor(user)) return undefined;
      running.set(user, under + 1);
      count(user, 1);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        running.set(user, running.get(user)! - 1);
        count(user, -1);
      };
    },
    run: async (user, service, generation, fn, seen) => {
      const scope: Scope = { generation, seen, sessions: new WeakMap(), done: [] };
      const still = () => {
        const found = connectionOf(user, service);
        if (found.error !== undefined || found.entry.connection.sealedSha256 !== generation) return false;
        if (!scope.asked) return true;
        const now = askable(user, service, scope.asked.tool);
        return now.error === undefined && now.definition === scope.asked.definition;
      };
      const slot = still()
        ? inSlot(
            user,
            still,
            async (signal, hold) => {
              try {
                return await scopes.run(scope, () => fn(signal));
              } finally {
                for (const done of scope.done) hold(done());
              }
            },
            () => count(user, -1),
          )
        : undefined;
      if (!slot) return undefined;
      count(user, 1);
      return slot.done;
    },
    toolHash: (user) => async (service, tool, signal) => {
      const scope = scopes.getStore()!;
      const found = connectionOf(user, service);
      if (found.error !== undefined) return undefined;
      const { connection } = found.entry;
      const before = askable(user, service, tool);
      scope.asked = { tool, definition: before.error === undefined ? before.definition : undefined };
      const opened = await listing(user, signal, (limited) => backend.tool({ ...connection, service }, tool, limited));
      if (opened?.done) scope.done.push(() => opened.done!());
      if (opened?.definition === undefined) return undefined;
      scope.sessions.set(signal, opened);
      const ruled = askable(user, service, tool);
      if (ruled.error === undefined && ruled.definition !== opened.definition) {
        scope.seen.why = "definition-changed";
        noteDefinition(user, service, tool, opened.definition);
      }
      return opened.definition;
    },
    runFor: (user) => (definition) => async (request, signal) => {
      const scope = scopes.getStore()!;
      const { connectionId: service, tool } = request;
      const found = scope.sessions.get(signal);
      const now = askable(user, service, tool);
      const unsent = (why: string) => {
        scope.seen.why = why;
        note({ user, op: "ask", service, tool, outcome: "refused", reason: why });
        return { status: "not_sent" as const, error: new GatewayError("refused", why) };
      };
      // No await between these checks and the send.
      if (signal.aborted || stopped) return unsent("not-sent");
      if (now.error !== undefined || now.connection!.sealedSha256 !== scope.generation) return unsent("changed");
      if (!found || now.definition !== definition || found.definition !== definition) return unsent("definition-changed");
      const about = { user, service, tool, callId: note.start(user, service, tool) };
      unfinished.add(about);
      try {
        const result = HelperResultSchema.parse(await found.run(request.args, signal));
        note({ ...about, op: "ask", ran: true, outcome: "ok" });
        return { status: "done" as const, ...result };
      } catch (error) {
        const sent = !(error instanceof CallFailed && !error.sent);
        note({ ...about, op: "ask", ran: true, outcome: "failed", reason: "service call failed" });
        return { status: sent ? ("unknown" as const) : ("not_sent" as const), error: new GatewayError("unreachable", "service call failed") };
      } finally {
        unfinished.delete(about);
      }
    },
    put: (body) => putAsk(body),
    log: (user, line) => log(JSON.stringify({ user, op: "ask", reason: line })),
  });

  const ask = async (user: string, service: string, tool: string, args: unknown = {}, thread?: string): Promise<Reply> => {
    const granted = askable(user, service, tool);
    const refuse = (error: string) => refused({ user, op: "ask", service: granted.service, tool: granted.tool }, error);
    if (granted.error !== undefined) return refuse(granted.error);
    if (!isArgsObject(args)) return refuse(REFUSAL.badRequest);
    const still = () => {
      const now = askable(user, service, tool);
      return now.error === undefined && now.definition === granted.definition && canonicalJson(now.connection) === canonicalJson(granted.connection);
    };
    const connection = granted.connection!;
    const slot = placeFor(user)
      ? inSlot(
          user,
          still,
          async (signal, hold) => {
            const found = await listing(user, signal, (limited) => backend.tool({ ...connection, service }, tool, limited));
            hold(found?.done?.());
            return found?.definition;
          },
          () => count(user, -1),
        )
      : undefined;
    if (!slot) return refuse("busy");
    count(user, 1);
    try {
      const definition = await slot.done;
      if (definition === undefined) return refuse("tool not available");
      if (definition !== granted.definition) {
        noteDefinition(user, service, tool, definition);
        return refuse("tool definition changed");
      }
    } catch (error) {
      return refuse(whyNot(error) ?? "service call failed");
    }
    if (!still()) return refuse(askable(user, service, tool).error ?? CHANGED);
    const key = [connection.key, connection.key.trim().replace(/^Bearer\s+/i, "")];
    const context = {
      service: ConnectionKindSchema.parse(connection.kind),
      origin: originOf(connection.address),
      definitionHash: granted.definition!,
      credentialGeneration: connection.sealedSha256!,
      key,
      thread,
    };
    let id: string;
    try {
      ({ id } = await asks.file(user, context, service, tool, args));
    } catch (error) {
      if (error instanceof AskUnsure) return refuse(REFUSAL.internal);
      return refuse(filingRefusal(error));
    }
    try {
      note({ user, op: "ask", service, tool, outcome: "ok" });
      return asks.asked(user, id);
    } catch {
      return refuse(REFUSAL.internal);
    }
  };

  const withAsks = async (user: string, op: string, act: () => Reply | Promise<Reply>): Promise<Reply> => {
    if (!current.ok) return refused({ user, op }, current.reason);
    try {
      return await act();
    } catch {
      return refused({ user, op }, "the asks cannot be used");
    }
  };

  const apply = async (signed: SignedChange, keep = false): Promise<Reply> => {
    const line = { user: undefined, op: "apply" };
    if (!current.ok) return refused(line, current.reason);
    let facts: Signed | undefined;
    const verdict = await judge(config, current.state, current.privateKey, signed, Date.now(), (seen) => (facts = seen), asks.pending);
    const known = () => facts && { change: facts.kind, version: facts.version, changeId: facts.changeId, target: facts.target };
    const own = ownStatement(config, signed);
    const kept = own && { changeId: own.changeId, expiresAt: own.expiresAt };
    const reason = !verdict.ok ? verdict.reason : verdict.waiting && full(current.state) ? REFUSAL.tooManyWaiting : undefined;
    if (!verdict.ok || reason !== undefined) {
      const why = reason!;
      const code = codeOf(why);
      const base = verdict.heard ?? current.state;
      const answer = keep && kept && !full(current.state) && !["wrong-version", "no-spare", "unsaved", "not-ready", "internal"].includes(code);
      const state = answer ? record(base, { ...kept, outcome: "refused", code }) : base;
      const failed = state === current.state ? undefined : save({ ...line, ...known() }, current, state, false, why, true);
      return failed ?? refused({ ...line, ...known() }, why);
    }
    const about = { ...line, ...known(), service: verdict.service };
    const next = kept ? record(verdict.state, { ...kept, outcome: verdict.waiting ? "waiting" : "applied" }) : verdict.state;
    const needsRoom = verdict.waiting || verdict.approval;
    const unsaved = save(about, current, next, needsRoom, verdict.waiting ? "waiting for confirmation on the computer" : undefined);
    return unsaved ?? { ok: true, version: verdict.state.version, ...(verdict.waiting ? { waiting: true } : {}) };
  };

  // Returns the refusal if the state was not saved. `needsRoom`: refuse without a spare file; false for a change that only takes away.
  // `quiet`: only the outcome record changes. Every change that stops waiting is answered in the same save.
  const save = (
    about: About,
    ready: Ready,
    next: State,
    needsRoom?: boolean,
    reason?: string,
    quiet?: boolean,
    dropped: HelperRefusalCode = "superseded",
  ): Reply | undefined => {
    const now = Date.now();
    const pruned = prune(closeDropped(config, ready.state, next, dropped, now), now);
    const state = pruned.approvals ? { ...pruned, approvals: pruned.approvals.filter((a) => statementOf(a).expiresAt > now) } : pruned;
    if (needsRoom && !hasSpare) {
      hasSpare = makeSpare(stateDir, ready.state);
      if (!hasSpare) return refused(about, REFUSAL.noSpare);
    }
    try {
      hasSpare = saveState(stateDir, state);
    } catch {
      // What is on disk is unknown now, so nothing is trusted until a restart reads it again.
      current = { ok: false, reason: REFUSAL.unsaved };
      revoke();
      note({ ...about, outcome: "failed", reason: current.reason });
      return { ok: false, error: current.reason };
    }
    current = { ...ready, state };
    revoke();
    asks.sweep();
    if (!quiet) note({ ...about, outcome: "ok", ...(reason === undefined ? {} : { reason }) });
    if (!hasSpare) note({ user: undefined, root: about.root, op: about.op, outcome: "failed", reason: REFUSAL.noSpare });
    return undefined;
  };

  const releasedBy = (state: State, blocks: State["blocks"]) =>
    config.wolves.flatMap(({ user }) =>
      servicesInEffect(config, state, user).flatMap(({ service, rules }) =>
        rules.flatMap(({ tool, mode }) =>
          mode !== "off" && blocked(state, user, service, tool) && !blocked({ ...state, blocks }, user, service, tool) ? [{ user, service, tool, mode }] : [],
        ),
      ),
    );

  const waitingList = (state: State): Reply => {
    // Any account with administrator rights can become root and read every key, so all are listed, not only the change's.
    const users = config.wolves.map(({ user }) => user);
    const settled = settle(state, boundTo(config), Date.now());
    const changes = settled.waiting.map(({ statement, keyHash }) => {
      const parsed = statementOf({ statement });
      const { changeId, user, change } = parsed;
      const entry = "service" in change ? servicesInEffect(config, state, user).find((s) => s.service === change.service) : undefined;
      const mark = change.kind === "key" ? { marked: waitingMarked(settled, { user, change }, keyHash) } : {};
      const base = { changeId, statement, sha256: sha256Of(statement), ...mark };
      if (change.kind === "blocks") return { ...base, released: releasedBy(state, change.blocks) };
      if (!entry) return base;
      const { kind, address, header, privateOrigin } = entry.connection;
      const tools = entry.rules.map((r) => ({ ...r, blocked: blocked(state, user, entry.service, r.tool) }));
      return { ...base, connection: { kind, address, header, privateOrigin }, tools };
    });
    const marked = config.wolves.flatMap(({ user }) =>
      servicesInEffect(config, state, user)
        .filter((s) => readsMarked(state, s))
        .map((s) => ({ user, service: s.service, address: s.connection.address, alsoUsedBy: sameKey(settled, user, s) })),
    );
    return { ok: true, stateHash: stateHashOf(state), blocks: state.blocks, users, changes, marked } satisfies List;
  };

  const configNow = (): Config | undefined => {
    try {
      return reload?.();
    } catch {
      return undefined;
    }
  };

  const asRoot = async (request: z.infer<typeof RootRequestSchema>): Promise<Reply> => {
    const line = { user: undefined, root: true, op: request.op };
    if (!current.ok) return refused(line, current.reason);
    if (request.op === "list") return waitingList(current.state);
    const now = Date.now();
    if (request.op === "disconnect") {
      const { user, service } = request;
      const about = { ...line, target: user, service };
      const next = disconnectLocally(settle(current.state, boundTo(config), now), user, service, now);
      if (!next) return refused(about, REFUSAL.notConnected);
      return save(about, current, next, false, undefined, false, "computer-changed") ?? { ok: true };
    }
    if (request.op === "replaced") {
      const about = { ...line, target: request.user, service: request.service };
      const verdict = declareReplaced(config, current.state, request);
      if (!verdict.ok) return refused(about, verdict.reason);
      return save(about, current, verdict.state, true) ?? { ok: true };
    }
    const { changeId } = request;
    const found = current.state.waiting.map(statementOf).find((s) => s.changeId === changeId);
    const about = {
      ...line,
      changeId,
      ...(found && { change: found.change.kind, version: found.version, target: found.user }),
      service: found && "service" in found.change ? found.change.service : undefined,
    };
    if (request.op === "reject") {
      if (!found) return refused(about, REFUSAL.noSuchChange);
      const state = settle(current.state, boundTo(config), now);
      const waiting = state.waiting.filter((w) => statementOf(w).changeId !== changeId);
      const { expiresAt } = found;
      return save(about, current, record({ ...state, waiting }, { changeId, outcome: "refused", code: "rejected", expiresAt }), true) ?? { ok: true };
    }
    const verdict = await approve(config, configNow(), current.state, current.privateKey, request, now);
    if (!verdict.ok) return refused(about, verdict.reason);
    const state = record(verdict.state, { changeId, outcome: "applied", expiresAt: found?.expiresAt ?? now });
    return save(about, current, state, true) ?? { ok: true, ...(verdict.marked === undefined ? {} : { marked: verdict.marked }) };
  };

  // One at a time: the version, used-ID and state-hash checks must see the change before them.
  const inTurn = <T>(act: () => Promise<T>): Promise<T> => {
    const next = applying.then(act);
    applying = next.catch(() => {});
    return next;
  };

  const handle = async (caller: Caller, message: unknown): Promise<Reply> => {
    if ("root" in caller) {
      const asked = RootRequestSchema.safeParse(message);
      if (!asked.success) return refused({ user: undefined, root: true, op: "unknown" }, REFUSAL.badRequest);
      return inTurn(() => asRoot(asked.data));
    }
    const user = caller.operator ? undefined : caller.user;
    const parsed = RequestSchema.safeParse(message);
    if (!parsed.success) return refused({ user, op: "unknown" }, REFUSAL.badRequest);
    const request = parsed.data;
    if (request.op === "status") return status(caller);
    if (request.op === "apply") {
      if (!caller.operator) return refused({ user, op: "apply" }, "not allowed on this socket");
      return inTurn(() => apply(request));
    }
    if (caller.operator) return refused({ user, op: request.op }, "not allowed on this socket");
    if (request.op === "call") return call(caller.user, request.service, request.tool, request.args);
    if (request.op === "tools") return toolsOf(caller.user, request.service, request.tool, request.from);
    if (request.op === "list") return list(caller.user);
    if (request.op === "ask") return withAsks(caller.user, "ask", () => ask(caller.user, request.service, request.tool, request.args, request.thread));
    return withAsks(caller.user, "asked", () => asks.asked(caller.user, request.id));
  };

  const deliver = async (signed: SignedChange): Promise<HelperAckBody | undefined> => {
    if (!current.ok) return undefined;
    const own = ownStatement(config, signed);
    const answered = () => own && current.ok && current.state.outcomes?.find((o) => o.changeId === own.changeId);
    const earlier = answered();
    if (earlier) return ackOf(earlier, current.state.version);
    const reply = await apply(signed, true);
    if (!current.ok) return undefined;
    const kept = answered();
    if (kept) return ackOf(kept, current.state.version);
    if (reply.ok) return undefined;
    const code = codeOf(reply.error);
    const changeId = own?.changeId ?? claimedId(signed.statement);
    if (changeId === undefined || code === "unsaved" || code === "internal") return undefined;
    return ackOf({ changeId, outcome: "refused", code }, current.state.version);
  };

  const outbox = async (): Promise<HelperAckBody[]> => {
    if (!current.ok) return [];
    const settled = settle(current.state, boundTo(config), Date.now());
    if (settled.waiting.length < current.state.waiting.length) save({ user: undefined, op: "expire" }, current, settled, false, undefined, true);
    if (!current.ok) return [];
    const { outcomes = [], version } = current.state;
    return outcomes.filter((o) => !o.sent).map((o) => ackOf(o, version));
  };

  const taken = (answer: HelperAckBody): void => {
    if (!current.ok) return;
    const { outcomes = [] } = current.state;
    const same = (o: (typeof outcomes)[number]) => o.changeId === answer.changeId && o.outcome === answer.outcome;
    if (!outcomes.some((o) => same(o) && !o.sent)) return;
    const next = { ...current.state, outcomes: outcomes.map((o) => (same(o) ? { ...o, sent: true } : o)) };
    save({ user: undefined, op: "sent" }, current, next, false, undefined, true);
  };

  const report = (): HelperStatusBody | undefined => {
    if (!current.ok) return undefined;
    const now = Date.now();
    const state = settle(current.state, boundTo(config), now);
    const waiting = state.waiting.map((w) => {
      const { changeId, user, change, expiresAt } = statementOf(w);
      return {
        changeId,
        user,
        kind: change.kind as "key" | "rules" | "blocks",
        expiresAt,
        ...("service" in change ? { service: change.service } : {}),
        ...(change.kind === "key" ? { keyCode: keyCodeOf(change.sealedSha256) } : {}),
      };
    });
    return {
      version: state.version,
      ...(state.outcomes?.some((o) => !o.sent) ? { unsent: true as const } : {}),
      waiting,
      localDisconnects: state.localDisconnects,
      services: config.wolves.flatMap(({ user }) =>
        servicesInEffect(config, state, user).map((s) => ({ user, service: s.service, ...(readsMarked(state, s) ? { readableByWolf: true as const } : {}) })),
      ),
    };
  };

  const connections = () => {
    if (!current.ok) return [];
    const { state } = current;
    return config.wolves.flatMap(({ user }) =>
      servicesInEffect(config, state, user)
        .filter((s) => s.connection.kind !== "google")
        .map((s) => ({
          user,
          service: s.service,
          stamp: sha256Of(canonicalJson({ ...s, blocks: state.blocks, drifted: drifted.get(`${user} ${s.service}`) ?? {} })),
        })),
    );
  };

  /** Refuses further calls, and writes what the log still holds and the calls still running. */
  const close = () => {
    stopped = true;
    for (const about of unfinished) note({ ...about, op: "call", ran: true, outcome: "failed", reason: "helper stopped before it finished" });
    unfinished.clear();
    note.flush();
  };

  return Object.assign(handle, {
    close,
    catalogue,
    deliver: (signed: SignedChange) => inTurn(() => deliver(signed)),
    outbox: () => inTurn(outbox),
    taken: (answer: HelperAckBody) => inTurn(async () => taken(answer)),
    report,
    connections,
    asks,
  });
}
