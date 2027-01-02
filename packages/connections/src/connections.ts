import {
  type connectService,
  type ApprovalPort,
  GatewayError,
  type CallOutcome,
  type ListedTool,
  type Requester,
  type RunApproved,
  type ServiceConnection,
  type ServiceOptions,
  type ToolListing,
  type ToolRule,
} from "@wolfpack/gateway";
import { dirname } from "node:path";
import {
  googleBlocks,
  parseGoogleUrl,
  type AckConnectionChangeBody,
  type ConnectionChange,
  type ConnectionRulesResponse,
  type ConnectionStatusBody,
  type SignInChange,
} from "@wolfpack/protocol";
import type { ConnectionsHub, SealPort } from "./ports.js";
import { catalogueBody } from "./catalogue.js";
import { createDenStore, MARKS_MAX, StoreError, type ConnectionRecord, type KeyPair, type Marks, type UsedChange } from "./den-store.js";
import { failureOf, type Failure } from "./failures.js";
import type { ConnectionsFolder } from "./folder.js";
import { readRules, type RuleSource } from "./rules.js";
import { createSignInStore, type SignInStore } from "./token-store.js";
import { createGoogleSignIn } from "./google-sign-in.js";
import { googleService, type GoogleService } from "./google.js";
import { createSignIns, type OAuthPort } from "./sign-ins.js";
import type { WithConnection } from "./tool-asks.js";

const POLL_MS = 5_000;
const POLL_MAX_MS = 60_000;
const REGISTER_MS = 60_000;
const LIST_MS = 5 * 60_000;
const REFRESH_AT_ONCE = 3;
const FRESH_MS = 5 * 60_000;

export const blocksFor = (blocks: ConnectionRulesResponse["blocks"], service: string | undefined, origin: string | undefined) =>
  (service === "google" ? googleBlocks(blocks) : blocks).filter((b) => b.service === service || b.service === origin);

type CallCheck = { rule: ToolRule | undefined; blocked: readonly string[]; ask?: boolean };

export interface ServiceAccess {
  omitted(id: string): number;
  connection(id: string): { origin: string } | undefined;
  tools(id: string, options?: { fresh?: boolean; signal?: AbortSignal }): Promise<ListedTool[]>;
  call(
    id: string,
    tool: string,
    args: Record<string, unknown>,
    check: CallCheck,
    options?: { signal?: AbortSignal; recheck?: () => Promise<CallCheck | undefined>; approvals?: ApprovalPort },
  ): Promise<CallOutcome>;
}

interface ApprovedAccess {
  credential(id: string): { generation: string; key: string; tokens?: () => Promise<string[]> } | undefined;
  withConnection: WithConnection;
  toolHash(connectionId: string, tool: string, signal: AbortSignal): Promise<string | undefined>;
  runFor(definitionHash: string): RunApproved;
  ready(): boolean;
}

export interface Connections extends ServiceAccess, ApprovedAccess {
  start(): void;
  sync(): Promise<void>;
  stop(): Promise<void>;
  stopRenewals(): Promise<void>;
  renewing(): boolean;
}

export interface ConnectionsOptions {
  folder: ConnectionsFolder;
  /** One store per host, wolf and folder. An injected one does its own folder check. */
  signInStore?: SignInStore;
  wolf: string;
  hub: ConnectionsHub;
  rules: RuleSource;
  seal: SealPort;
  log: (line: string) => void;
  connect: typeof connectService;
  oauth: OAuthPort;
  requester: Requester;
  now?: () => number;
  pollMs?: number;
}

const replayed = (message: string): Failure => ({ reason: "replay", message });
const failed = (failure: Failure): AckConnectionChangeBody => ({ ok: false, ...failure });
export class ConnectionGone extends GatewayError {
  constructor(message: string) {
    super("refused", message);
  }
}
const notConnected = () => new ConnectionGone("this service is not connected on this wolf");
const gone = () => new ConnectionGone("this service was disconnected or its key replaced");
const notSent = (error: GatewayError): CallOutcome => ({ status: "not_sent", error });

function unlessAborted<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("stopping"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function createConnections(o: ConnectionsOptions): Connections {
  const { seal, now = Date.now, connect, oauth, requester, pollMs = POLL_MS } = o;
  const log = (line: string) => o.log(`connections: ${line}`);
  const store = createDenStore(o.folder);
  const signInStore = o.signInStore ?? createSignInStore(o.folder);
  const stopping = new AbortController();
  const bound = <T>(answer: Promise<T>) => unlessAborted(stopping.signal, answer);
  const hub: ConnectionsHub = {
    registerKey: (key) => bound(o.hub.registerKey(key)),
    changes: () => bound(o.hub.changes()),
    ack: (id, body) => bound(o.hub.ack(id, body)),
    reportStatus: (id, body) => bound(o.hub.reportStatus(id, body)),
    publishCatalogue: (id, body) => bound(o.hub.publishCatalogue(id, body)),
  };
  const rules = () => bound(readRules(o.rules));
  let records: Map<string, ConnectionRecord> | undefined;
  let keys: KeyPair | undefined;
  let registeredAt: number | undefined;
  let refreshedAt: number | undefined;
  const listings = new Map<string, { listing: ToolListing; at: number; changeId: string }>();
  const unpublished = new Map<string, { at: number; delay: number }>();
  const reporting = new Map<string, Promise<void>>();
  const retired = new WeakMap<ConnectionRecord, AbortController>();
  const reported = new Map<string, ConnectionStatusBody["state"]>();
  const uses = new Map<Promise<unknown>, ConnectionRecord>();
  const said = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let refreshing: Promise<void> | undefined;
  let idle = false;
  let down = false;

  const logOnce = (line: string) => {
    if (said.has(line)) return;
    said.add(line);
    log(line);
  };
  const problem = (e: unknown) => (e instanceof StoreError || e instanceof GatewayError ? e.message : e instanceof Error ? e.name : "error");

  function open(): Map<string, ConnectionRecord> {
    if (records) return records;
    store.open(logOnce);
    const loaded = new Map(store.records(logOnce).map((r) => [r.id, r]));
    let marks: Marks;
    try {
      marks = store.marks();
    } catch (e) {
      logOnce(`${problem(e)}; no connection is loaded until this is fixed`);
      return new Map();
    }
    records = loaded;
    try {
      // A disconnect whose file could not be removed stays disconnected.
      for (const [id, mark] of Object.entries(marks)) if (mark.disconnectedAt !== undefined && loaded.delete(id)) store.remove(id);
    } catch (e) {
      logOnce(problem(e));
    }
    return records;
  }

  function retirement(record: ConnectionRecord): AbortController {
    let controller = retired.get(record);
    if (!controller) retired.set(record, (controller = new AbortController()));
    return controller;
  }

  const serviceOptions = (r: ConnectionRecord, signal: AbortSignal, key: string): ServiceOptions => {
    const header = r.keyHeader ?? "Authorization";
    return {
      url: r.url,
      approvedPrivateOrigin: r.privateOrigin,
      key,
      keyHeader: { name: header, prefix: header.toLowerCase() === "authorization" ? "Bearer " : "" },
      signal,
      retired: retirement(r).signal,
    };
  };

  const withStop = (signal?: AbortSignal) => (signal ? AbortSignal.any([signal, stopping.signal]) : stopping.signal);
  const whileCurrent = (record: ConnectionRecord, signal: AbortSignal) => AbortSignal.any([signal, retirement(record).signal]);

  async function withService<T>(
    record: ConnectionRecord,
    signal: AbortSignal,
    work: (s: ServiceConnection, key: string) => Promise<T>,
    { key = record.key, approvals }: { key?: string | undefined; approvals?: ApprovalPort | undefined } = {},
  ): Promise<T> {
    if (key === undefined) return signIns.use(record.id, signal, (token) => withService(record, signal, work, { key: token, approvals }));
    const service = parseGoogleUrl(record.url)
      ? googleService({
          connectionId: record.id,
          accessToken: async () => key,
          requester,
          retired: retirement(record).signal,
          rules,
          approvals,
        })
      : await connect(serviceOptions(record, signal, key));
    try {
      return await work(service, key);
    } finally {
      await service.close().catch(() => {});
    }
  }

  const current = (record: ConnectionRecord) => records?.get(record.id)?.changeId === record.changeId;
  const drained = () => Promise.allSettled([...uses.keys()]);
  const ended = (id: string) => Promise.allSettled([...uses].filter(([, r]) => r.id === id && retirement(r).signal.aborted).map(([use]) => use));

  async function report(record: ConnectionRecord, error?: unknown): Promise<void> {
    let body: ConnectionStatusBody = { state: "connected" };
    if (error !== undefined) {
      const kind = error instanceof GatewayError ? error.kind : undefined;
      // The hub takes only `needs_sign_in` for a sign-in, and only `key_failed` for a key.
      if (record.auth === "oauth") {
        if (kind !== "needs_sign_in") return;
        body = { state: "needs_sign_in", ...failureOf(error) };
      } else {
        if (kind !== "wrong_key" && kind !== "forbidden" && kind !== "refused_address" && kind !== "private_network") return;
        body = { state: "key_failed", ...failureOf(error) };
      }
    }
    if (!current(record) || reported.get(record.id) === body.state) return;
    const sent = hub.reportStatus(record.id, body).then(
      () => {
        if (current(record)) reported.set(record.id, body.state);
      },
      () => {
        /* said again at the next listing or call */
      },
    );
    reporting.set(record.id, sent);
    await sent;
  }

  async function called(record: ConnectionRecord, outcome: CallOutcome, token: string, signal: AbortSignal): Promise<void> {
    if (outcome.status === "done") return signIns.worked(record.id);
    let error: unknown = outcome.error;
    if (record.auth === "oauth" && outcome.error.kind === "wrong_key") await signIns.renew(record.id, token, signal).catch((e: unknown) => (error = e));
    await report(record, error);
  }

  async function publish(id: string): Promise<void> {
    const held = listings.get(id);
    if (!held) return void unpublished.delete(id);
    try {
      await hub.publishCatalogue(id, catalogueBody(held.listing, new Date(held.at).toISOString()));
      if (listings.get(id) === held) unpublished.delete(id);
    } catch (e) {
      const delay = Math.min((unpublished.get(id)?.delay ?? pollMs / 2) * 2, LIST_MS);
      unpublished.set(id, { delay, at: now() + delay });
      logOnce(`could not publish the tool list of ${id}: ${problem(e)}`);
    }
  }

  async function publishDue(): Promise<void> {
    for (const [id, retry] of [...unpublished]) if (now() >= retry.at) await publish(id);
  }

  async function list(record: ConnectionRecord, signal: AbortSignal): Promise<ToolListing> {
    let listing: ToolListing;
    try {
      const wait = whileCurrent(record, signal);
      listing = await withService(record, wait, (s) => s.listTools({ signal: wait }));
    } catch (e) {
      await report(record, e);
      throw e;
    }
    if (current(record)) {
      listings.set(record.id, { listing, at: now(), changeId: record.changeId });
      await publish(record.id);
      await report(record);
    }
    return listing;
  }

  async function fresh(record: ConnectionRecord, force: boolean, signal: AbortSignal): Promise<ToolListing> {
    const held = listings.get(record.id);
    if (!force && held && held.changeId === record.changeId && now() - held.at < LIST_MS) return held.listing;
    return list(record, signal);
  }

  async function take(
    change: Extract<ConnectionChange, { kind: "key" }>,
    used: UsedChange[],
    reached: () => void,
  ): Promise<AckConnectionChangeBody | undefined> {
    const all = open();
    const marks = store.marks();
    if (marks[change.connectionId]?.disconnectedAt !== undefined) return failed(replayed("this service was disconnected; add it again"));
    if (Object.keys(marks).length >= MARKS_MAX) {
      logOnce(`marks.json holds ${MARKS_MAX} connections; no key is taken until old entries are removed from it`);
      return failed({ reason: "store_failed", message: "the wolf has too many disconnected services to take a key; see its log" });
    }
    const old = all.get(change.connectionId);
    if (parseGoogleUrl(change.url)) return failed({ reason: "address_refused", message: "a Google connection signs in; it takes no key" });
    if (old?.auth === "oauth") return failed({ reason: "address_refused", message: "this connection signs in; it takes no key" });
    if (old && (old.url !== change.url || old.keyHeader !== change.keyHeader))
      return failed({ reason: "address_refused", message: "the address and header of a connection never change; disconnect it and add it again" });
    let opened: { key: string; issuedAt: number };
    try {
      opened = await seal.unseal(keys!.privateKey, change.sealed, seal.connectionSealContext({ ...change, wolf: o.wolf }));
    } catch {
      // Not recorded: anyone can make up a change that does not open.
      return failed({ reason: "bad_seal", message: "the sealed key could not be opened; enter it again" });
    }
    const { key, issuedAt } = opened;
    const entry: UsedChange = { id: change.changeId, at: issuedAt };
    // Kept for twice the window, so that a clock set back a little does not bring an old change back.
    const kept = [...used.filter((u) => u.at >= now() - 2 * FRESH_MS), entry];
    store.writeUsed(kept);
    const finish = (result: AckConnectionChangeBody) => {
      entry.result = result;
      try {
        store.writeUsed(kept);
      } catch (e) {
        if (!result.ok) throw e;
        logOnce(problem(e));
      }
      return result;
    };
    if (Math.abs(now() - issuedAt) > FRESH_MS)
      return finish(failed(replayed("this key change expired; enter the key again while the wolf is online, or check this computer's and the wolf's clocks")));
    // Browser times are compared only with browser times.
    if (issuedAt <= (marks[change.connectionId]?.issuedAt ?? -Infinity))
      return finish(failed(replayed("a newer key for this service was already used; enter the key again, or check the clock of the computer you use")));
    const next: ConnectionRecord = {
      id: change.connectionId,
      changeId: change.changeId,
      url: change.url,
      keyHeader: change.keyHeader,
      ...(change.privateOrigin ? { privateOrigin: change.privateOrigin } : {}),
      key,
    };
    let listing: ToolListing;
    reached();
    try {
      listing = await withService(next, stopping.signal, (s) => s.listTools({ signal: stopping.signal }));
    } catch (e) {
      // Stopping is not the service failing: the next start answers for this change.
      if (stopping.signal.aborted) return undefined;
      return finish(failed(failureOf(e)));
    }
    // Before the key itself: a crash in between only asks the owner to enter it again.
    store.writeMarks({ ...marks, [next.id]: { issuedAt } });
    store.save(next, logOnce);
    await adopt(next, listing);
    return finish({ ok: true });
  }

  async function adopt(next: ConnectionRecord, listing: ToolListing): Promise<void> {
    const all = open();
    const old = all.get(next.id);
    if (old) retirement(old).abort();
    all.set(next.id, next);
    listings.set(next.id, { listing, at: now(), changeId: next.changeId });
    unpublished.set(next.id, { at: now(), delay: pollMs / 2 });
    // The hub may have given up on a sign-in, so the next listing says it again.
    if (next.auth === "oauth") reported.delete(next.id);
    else reported.set(next.id, "connected");
    // A report about the old key, and every use of it, must be over before this answer reaches the hub.
    await reporting.get(next.id);
    await ended(next.id);
  }

  function retire(id: string): boolean {
    const all = open();
    const held = all.get(id);
    if (held) retirement(held).abort();
    all.delete(id);
    listings.delete(id);
    unpublished.delete(id);
    reported.delete(id);
    return held !== undefined;
  }

  function disconnect({ connectionId: id, changeId }: ConnectionChange): void {
    const known = retire(id);
    try {
      const marks = store.marks();
      const first = marks[id]?.disconnectedAt === undefined;
      if (!known && !marks[id] && Object.keys(marks).length >= MARKS_MAX) return;
      store.writeMarks({ ...marks, [id]: { disconnectedAt: now() } });
      if (first) {
        try {
          const recent = store.used().filter((u) => u.at >= now() - 2 * FRESH_MS);
          store.writeUsed([...recent, { id: changeId, at: now(), result: { ok: true } }]);
        } catch (e) {
          logOnce(problem(e));
        }
      }
    } finally {
      store.remove(id);
    }
  }

  const google = createGoogleSignIn({ tokens: signInStore, wolf: o.wolf, seal, oauth, now, store, records: open });
  const signIns = createSignIns({
    tokens: signInStore,
    wolf: o.wolf,
    seal,
    oauth: google.oauth,
    now,
    stopping: stopping.signal,
    host: {
      records: open,
      store,
      probe: (record, token) => withService(record, stopping.signal, (s) => s.listTools({ signal: stopping.signal }), { key: token }),
      adopt,
      retire,
      log: logOnce,
    },
  });

  async function apply(change: ConnectionChange | SignInChange, reached: () => void): Promise<AckConnectionChangeBody | undefined> {
    const all = open();
    if (change.kind === "disconnect") {
      try {
        await signIns.disconnect(change.connectionId, () => disconnect(change));
      } finally {
        await ended(change.connectionId);
      }
      return { ok: true };
    }
    if (change.kind === "sign_out") {
      try {
        return await signIns.signOut(change);
      } finally {
        await ended(change.connectionId);
      }
    }
    if (change.kind === "sign_in_start") return signIns.start(change, reached);
    if (change.kind === "sign_in_finish") return signIns.finish(change, keys!.privateKey, reached);
    if (all.get(change.connectionId)?.changeId === change.changeId) return { ok: true };
    const used = store.used();
    const before = used.find((u) => u.id === change.changeId);
    if (before) {
      if (!before.result) return failed({ reason: "store_failed", message: "the wolf stopped while checking this key; enter it again" });
      return before.result.ok ? failed(replayed("this key change was already used")) : before.result;
    }
    return take(change, used, reached);
  }

  async function answer(change: ConnectionChange | SignInChange, reached: () => void): Promise<AckConnectionChangeBody | undefined> {
    try {
      open();
      return await google.answer(change, keys?.privateKey, () => apply(change, reached));
    } catch (e) {
      logOnce(problem(e));
      // The hub forgets a sign-out at any answer.
      if (change.kind === "sign_out") return undefined;
      return failed({ reason: "store_failed", message: "the wolf could not use its connection store; see its log" });
    }
  }

  /** A connection the hub stops listing keeps its file: a reset or restored hub cannot be told apart from a removal. */
  async function refresh(): Promise<void> {
    const listed = new Set((await rules()).connections.map((c) => c.id));
    refreshedAt = now();
    const queue = [...open().values()].filter((r) => listed.has(r.id));
    const work = async () => {
      for (let record = queue.shift(); record && !stopping.signal.aborted; record = queue.shift()) {
        const { id } = record;
        if (current(record)) await fresh(record, false, stopping.signal).catch((e) => logOnce(`could not list the tools of ${id}: ${problem(e)}`));
      }
    };
    await Promise.all(Array.from({ length: REFRESH_AT_ONCE }, work));
  }

  async function ack(change: ConnectionChange | SignInChange, result: AckConnectionChangeBody): Promise<void> {
    try {
      await hub.ack(change.changeId, result);
    } catch (e) {
      if (change.kind !== "sign_in_start" || !result.ok || (e as { status?: number }).status !== 400) throw e;
      await hub.ack(change.changeId, failed({ reason: "address_refused", message: "the hub did not accept the service's sign-in address" }));
    }
  }

  async function handleChanges(unusable: string | undefined): Promise<number> {
    const handled = new Set<string>();
    for (;;) {
      const { changes } = await hub.changes();
      const slowKind = (c: ConnectionChange | SignInChange) => Number(c.kind !== "disconnect" && c.kind !== "sign_out");
      const todo = changes.filter((c) => !handled.has(c.changeId)).sort((a, b) => slowKind(a) - slowKind(b));
      let slow = false;
      for (const [index, change] of todo.entries()) {
        if (stopping.signal.aborted) return changes.length;
        handled.add(change.changeId);
        const result =
          unusable !== undefined && change.kind !== "disconnect" && change.kind !== "sign_out"
            ? failed({ reason: "store_failed", message: unusable })
            : await answer(change, () => (slow = index < todo.length - 1));
        if (result) await ack(change, result);
        if (slow) break;
      }
      if (!slow) return changes.length;
    }
  }

  async function sync(): Promise<void> {
    let unusable: string | undefined;
    try {
      open();
      keys ??= await store.keyPair(seal);
    } catch (e) {
      logOnce(`${problem(e)}; keys cannot be taken until this is fixed`);
      unusable = `the wolf cannot take keys: ${problem(e).replaceAll(dirname(o.folder.path), "<den>")}`.slice(0, 400);
    }
    if (keys && (registeredAt === undefined || now() - registeredAt >= REGISTER_MS)) {
      await hub.registerKey(keys.publicKey);
      registeredAt = now();
    }
    google.expire();
    const pending = await handleChanges(unusable);
    idle = pending === 0 && records?.size === 0;
    if (unusable !== undefined) return;
    await publishDue();
    if (refreshedAt === undefined || now() - refreshedAt >= LIST_MS)
      refreshing ??= refresh()
        .catch((e) => logOnce(`could not refresh the tool lists: ${problem(e)}`))
        .finally(() => (refreshing = undefined));
  }

  function schedule(delay: number): void {
    if (stopping.signal.aborted) return;
    timer = setTimeout(() => {
      running = sync().then(
        () => {
          down = false;
          schedule(idle ? pollMs * (2 + Math.random() / 2) : pollMs);
        },
        (e) => {
          if (!down && !stopping.signal.aborted) log(`cannot reach the hub (${problem(e)}); retrying`);
          down = true;
          registeredAt = undefined;
          schedule(Math.min(Math.max(delay, pollMs) * 2, POLL_MAX_MS));
        },
      );
    }, delay);
    timer.unref();
  }

  return {
    sync,
    start: () => schedule(0),
    stopRenewals: () => signIns.stop(),
    renewing: () => signIns.renewing(),
    async stop() {
      void signIns.stop();
      stopping.abort();
      clearTimeout(timer);
      await running;
      await refreshing;
      await drained();
      await signIns.stop();
    },
    omitted: (id) => listings.get(id)?.listing.dropped.length ?? 0,
    connection(id) {
      const r = records?.get(id);
      if (!r) return undefined;
      return { origin: new URL(r.url).origin };
    },
    async tools(id, { fresh: force = false, signal } = {}) {
      const record = records?.get(id);
      if (!record) throw notConnected();
      const { tools } = await fresh(record, force, withStop(signal)).catch((e: unknown) => {
        throw current(record) || !(e instanceof GatewayError) ? e : new ConnectionGone(e.message);
      });
      if (!current(record)) throw gone();
      return tools;
    },
    async call(id, tool, args, check, { signal, recheck, approvals } = {}) {
      const record = records?.get(id);
      if (!record) return { status: "not_sent", error: notConnected() };
      const stop = withStop(signal);
      try {
        const listing = await fresh(record, false, stop);
        const currentHash = listing.tools.find((t) => t.name === tool)?.hash;
        // The call keeps `stop` alone: once sent it may finish, and the gateway sends nothing for a retired key.
        let token = "";
        const outcome = await withService(
          record,
          whileCurrent(record, stop),
          async (s, key) => {
            token = key;
            const latest = recheck ? await recheck() : check;
            if (!current(record)) return { status: "not_sent" as const, error: gone() };
            if (!latest) return { status: "not_sent" as const, error: new GatewayError("refused", "the service rules no longer allow this call") };
            return s.callTool(tool, args, { ...latest, currentHash }, { signal: stop });
          },
          { approvals },
        );
        if (outcome.status === "not_sent" && !outcome.refusal && !current(record)) return { status: "not_sent", error: gone() };
        await called(record, outcome, token, stop);
        return outcome;
      } catch (e) {
        if (!current(record)) return { status: "not_sent", error: gone() };
        await report(record, e);
        return { status: "not_sent", error: e instanceof GatewayError ? e : new GatewayError("server_error", "the service's answer could not be used") };
      }
    },
    credential(id) {
      const r = records?.get(id);
      if (!r) return undefined;
      return { generation: r.changeId, key: r.key ?? "", ...(r.auth === "oauth" ? { tokens: () => signIns.tokens(r.id) } : {}) };
    },
    async withConnection(id, generation, fn) {
      const record = records?.get(id);
      if (record?.changeId !== generation || stopping.signal.aborted) return undefined;
      const signal = whileCurrent(record, stopping.signal);
      const use = Promise.resolve().then(() => fn(signal));
      uses.set(use, record);
      try {
        return await use;
      } finally {
        uses.delete(use);
      }
    },
    async toolHash(id, tool, signal) {
      const record = records?.get(id);
      if (!record) throw notConnected();
      const stop = withStop(signal);
      const { tools } = await unlessAborted(stop, list(record, stop));
      if (!current(record)) throw gone();
      return tools.find((t) => t.name === tool)?.hash;
    },
    ready: () => records !== undefined && !stopping.signal.aborted,
    runFor: (approved) => async (request, signal) => {
      const { connectionId, tool, args, precondition } = request;
      const record = records?.get(connectionId);
      if (!record) return notSent(notConnected());
      const google = parseGoogleUrl(record.url);
      if (precondition && !google) return notSent(new GatewayError("refused", "this service cannot check that the item is unchanged"));
      const stop = whileCurrent(record, withStop(signal));
      const stopped = () => notSent(current(record) ? new GatewayError("aborted", "the call was stopped before it was sent") : gone());
      try {
        const { tools } = await unlessAborted(stop, list(record, stop));
        const currentHash = tools.find((t) => t.name === tool)?.hash;
        let token = "";
        const outcome = await withService(record, stop, async (s, key) => {
          token = key;
          if (google) {
            if (!current(record) || stop.aborted) return stopped();
            if (currentHash !== approved) return notSent(new GatewayError("refused", "the tool's definition changed since it was approved"));
            return (s as GoogleService).runApproved(request, stop);
          }
          // Read last, so a tool switched off or blocked meanwhile is not called.
          const latest = await unlessAborted(stop, rules()).catch(() => undefined);
          if (!latest) return stop.aborted ? stopped() : notSent(new GatewayError("refused", "the current service rules could not be read"));
          const held = latest.connections.find((c) => c.id === connectionId);
          const rule = [...(held?.ask ?? []), ...(held?.allow ?? [])].find((r) => r.tool === tool);
          const origin = new URL(record.url).origin;
          const blocked = blocksFor(latest.blocks, held?.service, origin).some((b) => b.tool === undefined || b.tool === tool);
          if (!current(record) || stop.aborted) return stopped();
          if (currentHash !== approved) return notSent(new GatewayError("refused", "the tool's definition changed since it was approved"));
          return s.callTool(
            tool,
            args as Record<string, unknown>,
            { rule: rule && { allow: true, definitionHash: rule.hash }, blocked: blocked ? [tool] : [], currentHash },
            { signal: stop },
          );
        });
        await called(record, outcome, token, stop);
        return outcome;
      } catch (e) {
        if (stop.aborted || !current(record)) return stopped();
        void report(record, e);
        return notSent(e instanceof GatewayError ? e : new GatewayError("server_error", "the tool list could not be read"));
      }
    },
  };
}
