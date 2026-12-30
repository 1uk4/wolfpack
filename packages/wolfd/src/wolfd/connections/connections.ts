import { connectService, GatewayError, type CallOutcome, type ListedTool, type ServiceOptions, type ToolListing, type ToolRule } from "@wolfpack/gateway";
import type { AckConnectionChangeBody, ConnectionChange, ConnectionKind, ConnectionStatusBody } from "@wolfpack/protocol";
import type { ConnectionsHub, SealPort } from "../ports/connections.js";
import { catalogueBody } from "./catalogue.js";
import { createDenStore, StoreError, type ConnectionRecord, type KeyPair, type UsedChange } from "./den-store.js";
import { failureOf, type Failure } from "./failures.js";

/** A connection the hub stops listing keeps its file: a reset or restored hub cannot be told apart from a removal. */
const POLL_MS = 5_000;
const POLL_MAX_MS = 60_000;
const REGISTER_MS = 60_000;
const LIST_MS = 5 * 60_000;
const POSTHOG_ORIGIN = "https://mcp.posthog.com";

export interface ServiceAccess {
  omitted(id: string): number;
  connection(id: string): { service: ConnectionKind; origin: string } | undefined;
  tools(id: string, options?: { fresh?: boolean; signal?: AbortSignal }): Promise<ListedTool[]>;
  call(
    id: string,
    tool: string,
    args: Record<string, unknown>,
    check: { rule: ToolRule | undefined; blocked: readonly string[] },
    options?: { signal?: AbortSignal },
  ): Promise<CallOutcome>;
}

export interface Connections extends ServiceAccess {
  start(): void;
  sync(): Promise<void>;
  stop(): Promise<void>;
}

export interface ConnectionsOptions {
  den: string;
  wolf: string;
  hub: ConnectionsHub;
  seal: SealPort;
  log: (line: string) => void;
  connect?: typeof connectService;
  now?: () => number;
  pollMs?: number;
}

const refused = (message: string): Failure => ({ reason: "bad_seal", message });
const failed = (failure: Failure): AckConnectionChangeBody => ({ ok: false, ...failure });

export function createConnections(o: ConnectionsOptions): Connections {
  const { hub, seal, now = Date.now, connect = connectService, pollMs = POLL_MS } = o;
  const log = (line: string) => o.log(`connections: ${line}`);
  const store = createDenStore(o.den);
  const stopping = new AbortController();
  let records: Map<string, ConnectionRecord> | undefined;
  let keys: KeyPair | undefined;
  let registeredAt: number | undefined;
  let refreshedAt: number | undefined;
  const listings = new Map<string, { listing: ToolListing; at: number; changeId: string }>();
  const unpublished = new Set<string>();
  const reported = new Map<string, ConnectionStatusBody["state"]>();
  const said = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;

  const logOnce = (line: string) => {
    if (said.has(line)) return;
    said.add(line);
    log(line);
  };
  const problem = (e: unknown) => (e instanceof StoreError || e instanceof GatewayError ? e.message : e instanceof Error ? e.name : "error");

  function open(): Map<string, ConnectionRecord> {
    if (records) return records;
    store.open();
    records = new Map(store.records(logOnce).map((r) => [r.id, r]));
    return records;
  }

  const serviceOptions = (r: Omit<ConnectionRecord, "id" | "changeId">, signal: AbortSignal): ServiceOptions => ({
    url: r.url,
    approvedPrivateOrigin: r.privateOrigin,
    key: r.key,
    keyHeader: { name: r.keyHeader, prefix: r.keyHeader.toLowerCase() === "authorization" ? "Bearer " : "" },
    signal,
  });

  const withStop = (signal?: AbortSignal) => (signal ? AbortSignal.any([signal, stopping.signal]) : stopping.signal);

  async function withService<T>(record: ConnectionRecord, signal: AbortSignal, work: (s: Awaited<ReturnType<typeof connect>>) => Promise<T>): Promise<T> {
    const service = await connect(serviceOptions(record, signal));
    try {
      return await work(service);
    } finally {
      await service.close().catch(() => {});
    }
  }

  const current = (record: ConnectionRecord) => records?.get(record.id)?.changeId === record.changeId;

  async function report(record: ConnectionRecord, error?: unknown): Promise<void> {
    let body: ConnectionStatusBody = { state: "connected" };
    if (error !== undefined) {
      const kind = error instanceof GatewayError ? error.kind : undefined;
      if (kind !== "wrong_key" && kind !== "forbidden" && kind !== "refused_address") return;
      body = { state: "key_failed", ...failureOf(error) };
    }
    if (!current(record) || reported.get(record.id) === body.state) return;
    try {
      await hub.reportStatus(record.id, body);
      reported.set(record.id, body.state);
    } catch {
      /* said again at the next listing or call */
    }
  }

  async function publish(id: string): Promise<void> {
    const held = listings.get(id);
    if (!held) return void unpublished.delete(id);
    unpublished.add(id);
    try {
      await hub.publishCatalogue(id, catalogueBody(held.listing, new Date(held.at).toISOString()));
      unpublished.delete(id);
    } catch (e) {
      logOnce(`could not publish the tool list of ${id}: ${problem(e)}`);
    }
  }

  async function list(record: ConnectionRecord, signal: AbortSignal): Promise<ToolListing> {
    let listing: ToolListing;
    try {
      listing = await withService(record, signal, (s) => s.listTools({ signal }));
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

  async function take(change: Extract<ConnectionChange, { kind: "key" }>, used: UsedChange[]): Promise<AckConnectionChangeBody | undefined> {
    const all = open();
    const entry: UsedChange = { id: change.changeId };
    used.push(entry);
    store.writeUsed(used);
    const finish = (result: AckConnectionChangeBody) => {
      entry.result = result;
      store.writeUsed(used);
      return result;
    };
    const old = all.get(change.connectionId);
    if (old && (old.url !== change.url || old.keyHeader !== change.keyHeader))
      return finish(failed({ reason: "address_refused", message: "the address and header of a connection never change; disconnect it and add it again" }));
    let key: string;
    try {
      const context = seal.connectionSealContext({ ...change, wolf: o.wolf });
      key = (await seal.unseal(keys!.privateKey, change.sealed, context)).key;
    } catch {
      return finish(failed(refused("the sealed key could not be opened; enter it again")));
    }
    const next: ConnectionRecord = {
      id: change.connectionId,
      changeId: change.changeId,
      url: change.url,
      keyHeader: change.keyHeader,
      ...(change.privateOrigin ? { privateOrigin: change.privateOrigin } : {}),
      key,
    };
    let listing: ToolListing;
    try {
      listing = await withService(next, stopping.signal, (s) => s.listTools({ signal: stopping.signal }));
    } catch (e) {
      // Stopping is not the service failing: the next start answers for this change.
      if (stopping.signal.aborted) return undefined;
      return finish(failed(failureOf(e)));
    }
    store.save(next);
    all.set(next.id, next);
    listings.set(next.id, { listing, at: now(), changeId: next.changeId });
    unpublished.add(next.id);
    reported.set(next.id, "connected");
    return finish({ ok: true });
  }

  async function answer(change: ConnectionChange): Promise<AckConnectionChangeBody | undefined> {
    try {
      const all = open();
      if (change.kind === "disconnect") {
        all.delete(change.connectionId);
        listings.delete(change.connectionId);
        unpublished.delete(change.connectionId);
        reported.delete(change.connectionId);
        store.remove(change.connectionId);
        return { ok: true };
      }
      // Saved already: only the acknowledgement was lost.
      if (all.get(change.connectionId)?.changeId === change.changeId) return { ok: true };
      const used = store.used();
      const before = used.find((u) => u.id === change.changeId);
      if (before) {
        if (!before.result) return failed({ reason: "store_failed", message: "the wolf stopped while checking this key; enter it again" });
        return before.result.ok ? failed({ reason: "replay", message: "this key change was already used" }) : before.result;
      }
      return await take(change, used);
    } catch (e) {
      logOnce(problem(e));
      return failed({ reason: "store_failed", message: "the wolf could not use its connection store; see its log" });
    }
  }

  async function refresh(): Promise<void> {
    if (refreshedAt !== undefined && now() - refreshedAt < LIST_MS) {
      for (const id of [...unpublished]) await publish(id);
      return;
    }
    const listed = new Set((await hub.rules()).connections.map((c) => c.id));
    refreshedAt = now();
    for (const record of [...open().values()]) {
      if (stopping.signal.aborted || !listed.has(record.id)) continue;
      await fresh(record, false, stopping.signal).then(
        () => (unpublished.has(record.id) ? publish(record.id) : undefined),
        (e) => logOnce(`could not list the tools of ${record.id}: ${problem(e)}`),
      );
    }
  }

  async function sync(): Promise<void> {
    let unusable: unknown;
    try {
      open();
      keys ??= await store.keyPair(seal);
    } catch (e) {
      unusable = e;
      logOnce(`${problem(e)}; keys cannot be taken until this is fixed`);
    }
    if (keys && (registeredAt === undefined || now() - registeredAt >= REGISTER_MS)) {
      await hub.registerKey(keys.publicKey);
      registeredAt = now();
    }
    const { changes } = await hub.changes();
    for (const change of changes) {
      if (stopping.signal.aborted) return;
      if (change.kind === "key" && !keys) continue;
      const result = await answer(change);
      if (result) await hub.ack(change.changeId, result);
    }
    if (!unusable) await refresh();
  }

  function schedule(delay: number): void {
    if (stopping.signal.aborted) return;
    timer = setTimeout(() => {
      running = sync().then(
        () => schedule(pollMs),
        (e) => {
          logOnce(`cannot reach the hub (${problem(e)}); retrying`);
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
    async stop() {
      stopping.abort();
      clearTimeout(timer);
      await running;
    },
    omitted: (id) => listings.get(id)?.listing.dropped.length ?? 0,
    connection(id) {
      const r = records?.get(id);
      if (!r) return undefined;
      const origin = new URL(r.url).origin;
      return { service: origin === POSTHOG_ORIGIN ? "posthog" : "other", origin };
    },
    async tools(id, { fresh: force = false, signal } = {}) {
      const record = records?.get(id);
      if (!record) throw new GatewayError("refused", "this service is not connected on this wolf");
      return (await fresh(record, force, withStop(signal))).tools;
    },
    async call(id, tool, args, check, { signal } = {}) {
      const record = records?.get(id);
      if (!record) return { status: "not_sent", error: new GatewayError("refused", "this service is not connected on this wolf") };
      const stop = withStop(signal);
      try {
        const listing = await fresh(record, false, stop);
        const currentHash = listing.tools.find((t) => t.name === tool)?.hash;
        const outcome = await withService(record, stop, (s) => s.callTool(tool, args, { ...check, currentHash }, { signal: stop }));
        if (outcome.status !== "done") await report(record, outcome.error);
        return outcome;
      } catch (e) {
        await report(record, e);
        return { status: "not_sent", error: e instanceof GatewayError ? e : new GatewayError("server_error", "the service's answer could not be used") };
      }
    },
  };
}
