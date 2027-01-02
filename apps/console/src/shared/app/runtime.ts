// The app runtime, created once in the browser: the SDK client (mode from detectMode), the connection store, the event hub with topics
// following the hidden-systems pref, and the device snapshots. Views get it through useRuntime (app.tsx).
import { createBrowserClient, type BrowserClient } from "@wolfpack/client/browser";
import { consoleClientId } from "./client-id";
import { renewPairingId } from "../query/identity";
import { createEventHub, enabledTopics, SHELL_TOPICS, type EventHub } from "../events";
import type { SystemId, SystemManifest } from "../manifest";
import { detectMode, type DetectedMode } from "../modes";
import { PREF_KEYS } from "../prefs/keys";
import { DEFAULT_PROBE_INTERVAL_MS, DEFAULT_RETRY_PROBE_MS, modeSettings, type RuntimeConfig } from "./config";
import { createConnectionStore, startProbeLoop, type ConnectionStore } from "./connection";
import { localFetch } from "./local-fetch";
import { idbBackend } from "./idb-backend";
import { createDrafts, createSnapshotStore, snapshotPrefsCache } from "./device-store";

export interface AuthState {
  paired: boolean;
  /** True on a pack started by `wolfpack up`: wolfd answered GET /v1/keys with no token, so there is no hub, no pairing and no hub-only UI. */ local?: boolean;
  /** True when a 401 dropped the token (shows "pair again"). */ repair: boolean;
  /** True when workerd refused the signed token in direct mode: the hub token is still valid, only offline use needs a new pairing. */ offlineRepair?: boolean;
}

export interface Runtime {
  client: BrowserClient;
  mode: DetectedMode;
  hub: EventHub;
  connection: ConnectionStore;
  drafts: ReturnType<typeof createDrafts>;
  auth: { get(): AuthState; subscribe(fn: () => void): () => void; paired(): void };
  /** Re-reads the hidden-systems pref (also the connection probe) and restarts the event topics. */
  refresh(): Promise<void>;
  dispose(): void;
}

const LOCAL_RETRY_MS = 2000;
const hubDown = (status: number) => status === 502 || status === 503 || status === 504;

/** The hub itself answered a relayed request: it says a machine is offline or slow (503/504 whose v1 envelope has `error.details.presence` or a machine_* code). The hub is up. */
async function hubRelayedMachineError(res: Response): Promise<boolean> {
  if (res.status !== 503 && res.status !== 504) return false;
  try {
    const e = ((await res.clone().json()) as { error?: { code?: unknown; details?: { presence?: unknown } } } | null)?.error;
    return typeof e?.details?.presence === "string" || e?.code === "machine_offline" || e?.code === "machine_timeout";
  } catch {
    return false;
  }
}

export async function createRuntime(systems: readonly SystemManifest[], config: RuntimeConfig): Promise<Runtime> {
  if (process.env.NEXT_PUBLIC_PREVIEW_DEBUG === "1") void import("../debug/start").then((m) => m.startRecording());
  const mode = await detectMode(modeSettings(config));
  const connection = createConnectionStore(config.unreachableAfterMs !== undefined ? { unreachableAfterMs: config.unreachableAfterMs } : {});
  const snapshots = createSnapshotStore(idbBackend(), config.snapshots ?? {});
  // Every request reports to the connection store: a network failure or a gateway error is "down", any other answer is "up".
  let isLocal = false;
  const reporting: typeof fetch = async (input, init) => {
    try {
      const res = await (isLocal ? localFetch(fetch) : fetch)(input, init);
      connection.report(hubDown(res.status) && !(await hubRelayedMachineError(res)) ? "fail" : "ok");
      return res;
    } catch (e) {
      // A thread stream's own fetch failure says nothing about the hub: the thread page shows its own state for it.
      const threadStream = /\/v1\/threads\/[^/?]+\/stream(\?|$)/.test(input instanceof Request ? input.url : String(input));
      if (!threadStream && !(e instanceof DOMException && e.name === "AbortError")) connection.report("fail");
      throw e;
    }
  };
  const client = createBrowserClient({ mode, prefsCache: snapshotPrefsCache(snapshots), fetch: reporting, client: consoleClientId() });

  // A pack started by `wolfpack up` has no hub and no pairing: its wolfd answers the key list without a token (a hub says 401/404).
  // The probe never holds the console back (a hub that never answers must not blank the page): the console starts as a hub console and flips
  // once a probe says local. A failed probe (wolfd not up yet) is retried every LOCAL_RETRY_MS until one answers or the console is paired.
  let local = false;
  let everPaired = client.isPaired();
  let auth: AuthState = { paired: client.isPaired(), repair: false };
  const authSubs = new Set<() => void>();
  const setAuth = (a: AuthState) => {
    auth = a;
    for (const f of [...authSubs]) f();
  };
  let probing = false;
  let localTimer: ReturnType<typeof setInterval> | undefined;
  const stopLocalRetry = () => {
    if (localTimer !== undefined) clearInterval(localTimer);
    localTimer = undefined;
  };
  const probeLocal = async (): Promise<void> => {
    if (local || probing || client.isPaired()) return;
    probing = true;
    try {
      const r = await client.api.localKeys.list();
      if (r.local !== true || local || client.isPaired()) return;
      local = true;
      isLocal = true;
      stopLocalRetry();
      setAuth({ paired: true, repair: false, local: true });
      // Nothing hub-only runs on a local pack: localFetch answers those routes 404 without a request, and no event topics are asked.
      hub.setAllowedTopics(new Set());
    } catch {
      /* wolfd not up yet (or a hub that says 401/404): the retry timer asks again */
    } finally {
      probing = false;
    }
  };
  if (!client.isPaired()) {
    void probeLocal();
    localTimer = setInterval(() => void probeLocal(), config.retryProbeMs ?? LOCAL_RETRY_MS);
  }
  // A 401 on a console that never held a token is just "not paired yet" (the pairing screen or the local probe decides), never "repair".
  client.onRepair(() => {
    if (!local && everPaired) setAuth({ paired: false, repair: true });
  });
  client.onOfflineRepair(() => setAuth({ paired: auth.paired, repair: false, offlineRepair: true }));

  const hub = createEventHub({
    open: (a) =>
      client.api.events.stream(
        { query: { ...(a.types ? { types: a.types } : {}), ...(a.activity ? { activity: "1" as const } : {}) } },
        { signal: a.signal, onEventId: a.onEventId, ...(a.lastEventId !== undefined ? { lastEventId: a.lastEventId } : {}) },
      ),
    // A 4xx answer (a refused token, say) means the hub is there: that is a pair prompt, not "Reconnecting".
    onError: (e) => {
      const st = (e as { status?: unknown } | null)?.status;
      if (!(typeof st === "number" && st >= 400 && st < 500)) connection.report("fail");
    },
  });

  async function refresh(): Promise<void> {
    if (local) return; // a local pack has no prefs and no events: nothing to refresh
    if (!client.isPaired()) return void (await probeLocal());
    try {
      const r = await client.prefs.read<SystemId[]>(PREF_KEYS.hiddenSystems);
      hub.setAllowedTopics(new Set([...enabledTopics(systems, Array.isArray(r.value) ? r.value : []), ...SHELL_TOPICS]));
    } catch {
      /* unreachable with no copy, or 401 (the repair listener handles it): keep the topics as they are */
    }
  }

  const onOnline = () => {
    connection.report("online");
    void refresh();
  };
  const onOffline = () => connection.report("offline");
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  // A light probe at an editable interval while paired and the tab is visible: with no event stream open (no system subscribes yet) it is
  // the only way an outage shows, and while the hub is down it is how recovery shows. It is one pref read; every answer feeds the store.
  // Slow beat while connected, fast beat (retryProbeMs) while Reconnecting or Unreachable.
  const stopProbe = startProbeLoop({
    connection,
    probe: refresh,
    intervalMs: config.probeIntervalMs ?? DEFAULT_PROBE_INTERVAL_MS,
    retryMs: config.retryProbeMs ?? DEFAULT_RETRY_PROBE_MS,
    visible: () => document.visibilityState !== "hidden",
  });

  return {
    client,
    mode,
    hub,
    connection,
    drafts: createDrafts(snapshots),
    auth: {
      get: () => auth,
      subscribe: (fn) => {
        authSubs.add(fn);
        return () => {
          authSubs.delete(fn);
        };
      },
      paired: () => {
        renewPairingId();
        everPaired = true;
        stopLocalRetry();
        setAuth({ paired: true, repair: false });
        hub.resume();
      },
    },
    refresh,
    dispose() {
      stopProbe();
      stopLocalRetry();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      hub.close();
    },
  };
}
