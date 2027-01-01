"use client";
// Pack's hooks: the only thing the Pack page's sections call for data. Each section loads only its own data (the Devices tab never fetches the pack).
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { keyFingerprint, type Capability } from "@wolfpack/client/browser";
import type { WolfConnectionKey, PutGoogleClientBody } from "@wolfpack/protocol";
import { connectionMutations, connectionQueries, googleClientQuery, type ConnectionsApi } from "../../shared/query/connections-service";
import { recall, remember } from "./model/connections";
import { demoConnections } from "./model/connections-demo";
import { demoSendKeys } from "./model/send-keys-demo";
import type { KeyMachine } from "./model/keys";
import { useRuntime, useWritesEnabled } from "../../shared/app/app";
import { useTopic } from "../../shared/events/use-topic";
import { WATCH_RENEW_MS } from "@wolfpack/protocol";
import { asClientError, loadOf, useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { Api, UpdatesView } from "../../shared/sdk";
import type { ActivityHistoryRowWire, ModelRow } from "@wolfpack/protocol";
import { queries as frameQueries, type WorkspaceRow } from "../../shared/query/frame-service";
import type { DeviceRow, HealthView, MachinesData, WolvesData } from "./model";
import type { LoadMachine } from "./model/pack-load";
import {
  getHistory,
  hubNow,
  noteHubTime,
  recordHistory,
  recordLive,
  recordReadings,
  subscribeHistory,
  type LoadPoint,
} from "../../shared/pack/load-history";
import { PACK_SAMPLE, PACK_SAMPLE_KEY, sampleHistory } from "./model/pack-sample";
import {
  keyMutations,
  sendKeyMutations,
  sendKeyQueries,
  type SendKeysApi,
  keyUsesMutations,
  keyUsesQueries,
  keyQueries,
  localKeyMutations,
  localKeyQueries,
  type LocalKeys,
  machineMutations,
  machineQueries,
  mutations,
  queries,
  wolfMutations,
  wolfQueries,
  type DocRevisions,
  type InstructionsData,
  type MachineKeyList,
  type PromptRow,
  type SubscriptionView,
  type WolfEntry,
  readLoadHistory,
  unwatchPack,
  watchPack,
  updateMutations,
} from "./service";

export type { MachineKeyList, PromptRow, WolfEntry, WorkspaceRow };

function useApi() {
  return useRuntime().client.api;
}

export function useMachines(): QueryShape<MachinesData> {
  return useServiceQuery(queries.machines(useApi()));
}
export function useWolves(): QueryShape<WolvesData> {
  return useServiceQuery(queries.wolves(useApi()));
}
/** workerd reports load every 30 s; reading faster shows nothing new. */
const PACK_LOAD_POLL_MS = 30_000;
function packSampleOn(): boolean {
  try {
    return window.localStorage.getItem(PACK_SAMPLE_KEY) === "1";
  } catch {
    return false;
  }
}
export function usePackLoadRead(): QueryShape<LoadMachine[]> {
  const q = useServiceQuery(queries.load(useApi()));
  return packSampleOn() ? { ...q, data: PACK_SAMPLE, error: null } : q;
}
/** Runs `start` once per `key` while any mounted caller holds it; the last release stops it. */
function shareByKey<S>(running: WeakMap<object, { members: Set<S>; stop: () => void }>, key: object, member: S, start: (members: Set<S>) => () => void): () => void {
  let entry = running.get(key);
  if (!entry) {
    const members = new Set<S>([member]);
    entry = { members, stop: start(members) };
    running.set(key, entry);
  } else entry.members.add(member);
  const held = entry;
  return () => {
    held.members.delete(member);
    if (held.members.size > 0) return;
    running.delete(key);
    held.stop();
  };
}

type RefreshState = { refresh: () => unknown; failed: number };
const packPolls = new WeakMap<object, { members: Set<{ current: RefreshState }>; stop: () => void }>();

/** One poll for however many sidebars are mounted. */
export function usePackPoll(q: Pick<QueryShape<unknown>, "refresh" | "error">): void {
  const api = useApi();
  const state = useRefreshState(q);
  useEffect(() => shareByKey(packPolls, api, state, (members) => startRefresh(PACK_LOAD_POLL_MS, () => members.values().next().value!.current)), [api, state]);
}
/** One machine's last 3 min of load: filled from the hub after a reload, then by the live stream. Sample mode supplies a made-up one. */
export function useMachineHistory(id: string): LoadPoint[] | undefined {
  const sample = useMemo(() => (packSampleOn() ? sampleHistory(hubNow()) : null), []);
  const mine = () => (sample ?? getHistory())[id];
  return useSyncExternalStore(subscribeHistory, mine, mine);
}
export function usePackFeed(machines: LoadMachine[] | undefined): void {
  useEffect(() => {
    if (!machines || packSampleOn()) return;
    recordHistory(machines, hubNow());
  }, [machines]);
  // presence.load: about one point a second per machine while a console watches; the event's `machine` is the machine name, mapped to the row id.
  const rows = useRef(machines);
  rows.current = machines;
  useTopic("pack.load", (e) => {
    if (e.type !== "presence.load" || packSampleOn()) return;
    // The hub sends the v1 envelope: the payload is under `data` (the top-level `at` is an ISO string).
    const d = e.data as { machine?: unknown; at?: unknown; load?: { cpuPct: number; memPct: number } } | undefined;
    const load = d?.load;
    if (typeof d?.machine !== "string" || typeof d.at !== "number" || !load) return;
    const point = { at: d.at, cpuPct: load.cpuPct, memPct: load.memPct };
    // The event names the machine (presence `machine`); the history is keyed by the row id. No matching row: drop it.
    const row = rows.current?.find((m) => m.machine === d.machine);
    if (!row) return;
    noteHubTime(d.at);
    recordLive(row.id, point);
  });
}
function startWatch(api: ReturnType<typeof useApi>): () => void {
  const id = `w${Math.random().toString(36).slice(2, 12)}`;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const start = () => {
    if (timer !== undefined) return;
    let read = false;
    const watch = async () => {
      if (!(await watchPack(api, id)) || read) return;
      read = true;
      const past = await readLoadHistory(api);
      if (!past) return;
      noteHubTime(past.now);
      for (const m of past.machines) recordReadings(m.id, m.points);
    };
    void watch();
    timer = setInterval(() => void watch(), WATCH_RENEW_MS);
  };
  const onVis = () => {
    if (document.visibilityState !== "hidden") return start();
    const wasOn = timer !== undefined;
    stop();
    if (wasOn) void unwatchPack(api, id); // paused: drop the lease now so the hub stops asking workers for 1 s load
  };
  if (document.visibilityState !== "hidden") start();
  document.addEventListener("visibilitychange", onVis);
  return () => {
    document.removeEventListener("visibilitychange", onVis);
    const wasOn = timer !== undefined;
    stop();
    if (wasOn) void unwatchPack(api, id);
  };
}

const packWatches = new WeakMap<object, { members: Set<object>; stop: () => void }>();

/** Asks the hub for 1 s machine load while any caller is mounted and the tab is visible (the sidebar machine list): a lease renewed every WATCH_RENEW_MS, paused while the tab is hidden, dropped on unmount. Does nothing on an old hub. */
export function usePackWatch(): void {
  const api = useApi();
  useEffect(() => shareByKey(packWatches, api, {}, () => startWatch(api)), [api]);
}
export function useHealth(): QueryShape<HealthView> {
  return useServiceQuery(queries.health(useApi()));
}
/** The watchdog's recent kill records, refetched on the health cadence. Fetch errors are deliberately silent: no records show, and the Health section is unaffected. */
export function useKillRecords(pollMs?: number): ActivityHistoryRowWire[] {
  const q = useServiceQuery(queries.kills(useApi()));
  useHealthRefresh(q, pollMs);
  return q.data ?? [];
}
export function useDevices(): QueryShape<DeviceRow[]> {
  return useServiceQuery(queries.devices(useApi()));
}
/** The key names a machine has and whether each is set (never the values). `null`: no machine, nothing to ask. */
export function useMachineKeys(machine: string | null): QueryShape<MachineKeyList> {
  const api = useApi();
  return useServiceQuery(machine ? queries.machineKeys(api, machine) : null);
}

export function useWorkspaces(): QueryShape<WorkspaceRow[]> {
  return useServiceQuery(frameQueries.workspaces(useApi()));
}
export function useCreateWorkspace() {
  return useServiceMutation(mutations.createWorkspace(useApi()));
}
export function useUpdateWorkspace() {
  return useServiceMutation(mutations.updateWorkspace(useApi()));
}
export function useDeleteWorkspace() {
  return useServiceMutation(mutations.deleteWorkspace(useApi()));
}

export function useRestartMachine() {
  return useServiceMutation(mutations.restartMachine(useApi()));
}
/** The update poll while an update runs (2 s) and otherwise (15 s). */
export const UPDATE_POLL_MS = 15000;
export const UPDATE_POLL_RUNNING_MS = 2000;

/** The hub's updates view (what each machine runs and the newer release). `refresh` asks the hub again, which re-reads the release manifest. */
export function useUpdatesView(): QueryShape<UpdatesView> {
  return useServiceQuery(queries.updates(useApi()));
}
export function useRetryUpdate() {
  return useServiceMutation(mutations.retryUpdate(useApi()));
}
export function useRunMachineUpdate() {
  return useServiceMutation(updateMutations.runMachineUpdate(useApi()));
}
export function useRollbackMachine() {
  return useServiceMutation(updateMutations.rollbackMachine(useApi()));
}
export function useRunUpdate() {
  return useServiceMutation(mutations.runUpdate(useApi()));
}
export function useRestartWolf() {
  return useServiceMutation(mutations.restartWolf(useApi()));
}
export function useRetireWolf() {
  return useServiceMutation(mutations.retireWolf(useApi()));
}
export function useMintPairingCode(): MutationShape<Record<string, never>, { code: string; expiresAt: string }> {
  return useServiceMutation(mutations.mintPairingCode(useApi()));
}
export function useAddMachine(): MutationShape<{ name: string }, { code: string; expiresAt: string }> {
  return useServiceMutation(mutations.addMachine(useApi()));
}
export function useCreateWolf() {
  return useServiceMutation(mutations.createWolf(useApi()));
}
export function useModels(): QueryShape<ModelRow[]> {
  return useServiceQuery(frameQueries.models(useApi()));
}
export function useRevokeDevice() {
  return useServiceMutation(mutations.revokeDevice(useApi()));
}
export function useSendKey() {
  return useServiceMutation(mutations.sendKey(useApi()));
}
export function useAcknowledgeKey() {
  return useServiceMutation(mutations.acknowledgeKey(useApi()));
}

export function useKeyMachines(): QueryShape<KeyMachine[]> {
  return useServiceQuery(keyQueries.keyMachines(useRuntime().client.api));
}
export function useSendKeyCommand() {
  return useServiceMutation(keyMutations.sendKeyCommand(useRuntime().client.api));
}
export function useAckKeyChange() {
  return useServiceMutation(keyMutations.ackKeyChange(useRuntime().client.api));
}

/** The local pack's key slots, or `null` on a hub (no local keys route). */
export function useLocalKeys(): QueryShape<LocalKeys | null> {
  return useServiceQuery(localKeyQueries.localKeys(useRuntime().client.api));
}
export function useSetLocalKey() {
  return useServiceMutation(localKeyMutations.setLocalKey(useApi()));
}
export function useRemoveLocalKey() {
  return useServiceMutation(localKeyMutations.removeLocalKey(useApi()));
}

/**
 * What a provider's key is used for. Local pack: the slot's `uses` from the key list, saved by PUT /v1/keys/:slot.
 * Hub: the pack-wide ticks, saved by PUT /v1/pack/key-uses. A change shows at once and is put back, with `error`, when the save fails.
 */
export function useSetKeyUses(
  provider: string,
  all: readonly Capability[],
  from?: readonly Capability[],
): { uses: Capability[]; set: (cap: Capability, on: boolean) => void; error: string | null } {
  const api = useApi();
  const local = useLocalKeys().data;
  const row = local?.find((r) => r.provider === provider);
  const hub = useServiceQuery(local === null ? keyUsesQueries.keyUses(api) : null).data;
  const offs: Record<string, boolean> = row ? row.uses : (hub?.[provider] ?? {});
  const saved = from ?? all.filter((c) => offs[c] !== false);
  const [pending, setPending] = useState<Capability[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useServiceMutation(keyUsesMutations.setKeyUse(api));
  const uses = pending ?? [...saved];
  const set = (cap: Capability, on: boolean) => {
    const next = on ? (uses.includes(cap) ? uses : [...uses, cap]) : uses.filter((c) => c !== cap);
    setPending(next);
    setError(null);
    void save.run({ provider, slot: local === null ? null : (row?.slot ?? provider), uses: { [cap]: on } }).then((r) => {
      setPending(null);
      if (!r.ok) setError(r.error.message || "Not saved.");
    });
  };
  return { uses, set, error };
}

/** The poll the old health bar used as its fallback: every 8 s, doubling after each failed read up to 60 s, back to 8 s after a good one. */
export const HEALTH_POLL_MS = 8000;
export const HEALTH_POLL_MAX_MS = 60000;

export function useHealthRefresh(q: Pick<QueryShape<unknown>, "refresh" | "error">, baseMs: number = HEALTH_POLL_MS): void {
  const state = useRefreshState(q);
  useEffect(() => startRefresh(baseMs, () => state.current), [baseMs, state]);
}

function useRefreshState(q: Pick<QueryShape<unknown>, "refresh" | "error">): { current: RefreshState } {
  const state = useRef<RefreshState>({ refresh: q.refresh, failed: 0 });
  state.current.refresh = q.refresh;
  state.current.failed = q.error ? Math.max(state.current.failed, 1) : 0;
  return state;
}

function startRefresh(baseMs: number, state: () => RefreshState): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const next = () => {
    const wait = Math.min(HEALTH_POLL_MAX_MS, baseMs * 2 ** Math.min(state().failed, 6));
    timer = setTimeout(async () => {
      if (stopped) return;
      try {
        await state().refresh();
      } catch {
        /* the query keeps the error */
      }
      // The last holder may have left while the read ran; there is then no state to read.
      if (stopped) return;
      if (state().failed > 0) state().failed++;
      next();
    }, wait);
  };
  next();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/** A machine's update subscription; `null`: nothing to ask (offline, or the machine cannot answer). */
export function useSubscription(machine: string | null): QueryShape<SubscriptionView> {
  const api = useApi();
  return useServiceQuery(machine ? machineQueries.subscription(api, machine) : null);
}
export function useSetSubscription() {
  return useServiceMutation(machineMutations.setSubscription(useApi()));
}

export function useWolf(name: string): QueryShape<WolfEntry> {
  return useServiceQuery(wolfQueries.wolf(useApi(), name));
}
export function useWolfPrompts(name: string): QueryShape<PromptRow[]> {
  return useServiceQuery(wolfQueries.prompts(useApi(), name));
}
export function usePutPrompt() {
  return useServiceMutation(wolfMutations.putPrompt(useApi()));
}
export function useResetPrompt() {
  return useServiceMutation(wolfMutations.resetPrompt(useApi()));
}
export function useWolfSettings(name: string) {
  return useServiceQuery(wolfQueries.settings(useApi(), name));
}
export function usePutWolfSettings() {
  return useServiceMutation(wolfMutations.putWolfSettings(useApi()));
}
export function useUpdateWolf() {
  return useServiceMutation(wolfMutations.updateWolf(useApi()));
}
export function useRetireWolfTo() {
  return useServiceMutation(wolfMutations.retireWolf(useApi()));
}

export function useInstructions(workspace: string): QueryShape<InstructionsData> {
  return useServiceQuery(queries.instructions(useApi(), workspace));
}
/** `name` null: no document open, nothing to ask. */
export function useDocRevisions(workspace: string, name: string | null): QueryShape<DocRevisions> {
  const api = useApi();
  return useServiceQuery(name ? queries.docRevisions(api, workspace, name) : null);
}
export function usePutDoc() {
  return useServiceMutation(mutations.putDoc(useApi()));
}
export function useReadDoc() {
  return useServiceMutation(mutations.readDoc(useApi()));
}
export function useDeleteDoc() {
  return useServiceMutation(mutations.deleteDoc(useApi()));
}
export function useSetInstructionsSource() {
  return useServiceMutation(mutations.setInstructionsSource(useApi()));
}

const POLL_MS = 3000;

export const ConnectionsStandIn = createContext<{ api: ConnectionsApi; googleClient: Api["googleClient"]; scope: string; offline: boolean } | null>(null);

export function useConnectionsOnline(): boolean {
  const online = useWritesEnabled();
  return useContext(ConnectionsStandIn)?.offline ? false : online;
}

function useConnectionsApi(demo: string | null): { api: ConnectionsApi; scope: string } {
  const real = useRuntime().client.api;
  const standIn = useContext(ConnectionsStandIn);
  if (standIn) return standIn;
  if (process.env.NODE_ENV !== "production" && demo) return { api: demoConnections(demo), scope: demo };
  return { api: real.connections, scope: "" };
}

export function useConnections(wolf: string, demo: string | null) {
  const { api, scope } = useConnectionsApi(demo);
  return useServiceQuery(connectionQueries.list(api, scope, wolf));
}
export function useConnection(wolf: string, id: string, demo: string | null) {
  const { api, scope } = useConnectionsApi(demo);
  return useServiceQuery(connectionQueries.detail(api, scope, wolf, id));
}
export function useConnectionWrites(wolf: string, demo: string | null) {
  const { api, scope } = useConnectionsApi(demo);
  return {
    create: useServiceMutation(connectionMutations.create(api, scope, wolf)),
    replaceKey: useServiceMutation(connectionMutations.replaceKey(api, scope, wolf)),
    disconnect: useServiceMutation(connectionMutations.disconnect(api, scope, wolf)),
    startSignIn: useServiceMutation(connectionMutations.startSignIn(api, scope, wolf)),
    finishSignIn: useServiceMutation(connectionMutations.finishSignIn(api, scope, wolf)),
    signOut: useServiceMutation(connectionMutations.signOut(api, scope, wolf)),
    setRules: useServiceMutation(connectionMutations.setRules(api, scope, wolf)),
  };
}

export function useGoogleClient(hasHub: boolean) {
  const real = useRuntime().client.api.googleClient;
  const standIn = useContext(ConnectionsStandIn);
  const api = standIn?.googleClient ?? real;
  const q = useServiceQuery(hasHub ? googleClientQuery(api, standIn?.scope ?? "") : null);
  const { refresh } = q;
  const save = async (body: PutGoogleClientBody): Promise<{ ok: true } | { ok: false; error: { code?: string } }> => {
    try {
      await api.save({ body });
    } catch (e) {
      return { ok: false, error: asClientError(e) };
    }
    await refresh();
    return { ok: true };
  };
  return { load: loadOf(q), retry: () => void refresh(), save };
}

export function usePoll(on: boolean, refresh: () => Promise<void>): void {
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [on, refresh]);
}

export type KeyTrust =
  | { state: "none" }
  | { state: "checking" }
  | { state: "ok"; publicKey: string; fingerprint: string }
  | { state: "changed"; fingerprint: string; accept: () => void };

export function useKeyTrust(wolf: string, key: WolfConnectionKey | undefined, demo: string | null): KeyTrust {
  const name = `wolfpack:connection-key:${demo ? `demo:${demo}:` : ""}${wolf}`;
  const [seen, setSeen] = useState<{ publicKey: string; fingerprint: string } | null>(null);
  const [, setAccepted] = useState(0);
  const publicKey = key?.publicKey;
  useEffect(() => {
    if (!publicKey) return;
    let live = true;
    void keyFingerprint(publicKey).then((fingerprint) => {
      if (!live) return;
      if (recall(name) === undefined) remember(name, fingerprint);
      setSeen({ publicKey, fingerprint });
    });
    return () => {
      live = false;
    };
  }, [publicKey, name]);
  if (!publicKey) return { state: "none" };
  if (seen?.publicKey !== publicKey) return { state: "checking" };
  if (recall(name) === seen.fingerprint) return { state: "ok", ...seen };
  return {
    state: "changed",
    fingerprint: seen.fingerprint,
    accept: () => {
      remember(name, seen.fingerprint);
      setAccepted((n) => n + 1);
    },
  };
}

function useSendKeysApi(demo: string | null): { api: SendKeysApi; scope: string } {
  const api = useApi();
  if (process.env.NODE_ENV !== "production" && demo) return { api: demoSendKeys(demo), scope: demo };
  return { api, scope: "" };
}
export function useSendKeys(demo: string | null) {
  const { api, scope } = useSendKeysApi(demo);
  return useServiceQuery(sendKeyQueries.sendKeys(api, scope));
}
export function useSendKeyWrites(demo: string | null) {
  const { api, scope } = useSendKeysApi(demo);
  return { create: useServiceMutation(sendKeyMutations.create(api, scope)), revoke: useServiceMutation(sendKeyMutations.revoke(api, scope)) };
}
