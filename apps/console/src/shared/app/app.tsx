"use client";
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { EventHubProvider } from "../events";
import { DataProvider } from "../query/provider";
import { dataScope } from "../query/identity";
import type { SystemId, SystemManifest } from "../manifest";
import { PREF_KEYS } from "../prefs/keys";
import { SystemsProvider } from "../shell/systems-context";
import { EmptyPage } from "../ui/empty-page";
import { SystemsContext } from "../slots";
import { Shell } from "../shell/shell";
import { ConsolePresence } from "./console-presence";
import { AppearanceApplier } from "../../systems/settings/views/appearance-applier";
import { useHashPath } from "../shell/route-seam";
import { readRuntimeConfig } from "./config";
import { BootBoundary, BootError } from "./boot-error";
import { ConnectionBanner } from "./connection-banner";
import { UpdateBanner } from "./update-banner";
import { DesktopUpdateBanner } from "../shell/desktop-update-banner";
import { PushSync } from "../push/push-sync";
import { AppWorkChips } from "./work-chips";
import { ConnectingSplash, UnreachablePage } from "./unreachable-page";
import { createUnreachableGate } from "./unreachable-gate";
import { PairView } from "./pair-view";
import { readPairLink, routeGate, type PairLink } from "./pair-flow";
import { registerServiceWorker } from "./register-sw";
import { createRuntime, type Runtime } from "./runtime";

export const RuntimeContext = createContext<Runtime | null>(null);

/** Gives views a runtime. The app uses it; a test mounts a view with a fake runtime through it. */
export function RuntimeProvider({ runtime, children }: { runtime: Runtime; children: ReactNode }): ReactNode {
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

/** The app runtime for views: client, hub, connection and drafts. */
export function useRuntime(): Runtime {
  const r = useContext(RuntimeContext);
  if (!r) throw new Error("useRuntime outside <App>");
  return r;
}

/** False while the hub is not answering: views disable their write controls and show saved data as read-only. */
export function useWritesEnabled(): boolean {
  const rt = useRuntime();
  const s = useSyncExternalStore(
    rt.connection.subscribe,
    () => rt.connection.get(),
    () => rt.connection.get(),
  );
  return s.status === "connected" || s.status === "connecting";
}

function Ready({ runtime, systems, link }: { runtime: Runtime; systems: readonly SystemManifest[]; link: PairLink }): ReactNode {
  const conn = useSyncExternalStore(runtime.connection.subscribe, runtime.connection.get, runtime.connection.get);
  const auth = useSyncExternalStore(runtime.auth.subscribe, runtime.auth.get, runtime.auth.get);
  const path = useHashPath();
  const gate = useMemo(
    () =>
      createUnreachableGate({
        connection: runtime.connection,
        // Dev only: ?unreachable=1 forces the page so it can be checked without touching the hub.
        forced:
          process.env.NODE_ENV !== "production" && typeof window !== "undefined" && /[?&]unreachable=1/.test(window.location.search + window.location.hash),
      }),
    [runtime],
  );
  useEffect(() => () => gate.dispose(), [gate]);
  const gatePhase = useSyncExternalStore(gate.subscribe, gate.get, gate.get);
  // The pair route and an in-flight pairing link always win over the gate: pairing must work even with a token and an unreachable hub.
  const pairing = path.startsWith("/pair") || !link.settled;
  const unreachable = gatePhase === "page" && auth.paired && !pairing;
  const pending = gatePhase === "pending" && auth.paired && !pairing;
  useEffect(() => {
    const to = routeGate({ paired: auth.paired, path, offlineRepair: auth.offlineRepair === true, linkPending: !link.settled });
    if (to !== null) window.location.hash = `#${to}`;
  }, [auth.paired, auth.offlineRepair, path, link]); // `link` is one stable object whose `settled` PairView flips; the effect reads it fresh on each run
  useEffect(() => {
    void runtime.refresh();
  }, [runtime, auth.paired]);
  // The systems switched off on this device, for views that list per-system things (the Settings sections). Re-read when the route moves.
  const [hidden, setHidden] = useState<SystemId[]>([]);
  useEffect(() => {
    if (!auth.paired) return;
    let live = true;
    runtime.client.prefs.read<SystemId[]>(PREF_KEYS.hiddenSystems).then(
      (r) => {
        if (live) setHidden(Array.isArray(r.value) ? r.value : []);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [runtime, auth.paired, path]);
  // Cold open, first probe not answered: neither app nor page. Nothing (cached data, DataProvider) mounts before the decision.
  if (pending) return <ConnectingSplash />;
  if (unreachable) {
    // Replaces the whole app: no shell, no cached data behind it.
    return (
      <UnreachablePage
        onRetry={async () => {
          await runtime.refresh();
          return runtime.connection.get().status === "connected";
        }}
      />
    );
  }
  return (
    <RuntimeProvider runtime={runtime}>
      <EventHubProvider hub={runtime.hub}>
        <DataProvider hub={runtime.hub} {...dataScope(runtime)} paired={auth.paired}>
          <SystemsContext.Provider value={systems}>
            <SystemsProvider systems={systems} hidden={hidden}>
              <AppWorkChips systems={systems}>
                {auth.paired && !auth.local ? <ConsolePresence /> : null}
                {auth.paired ? <AppearanceApplier /> : null}
                <Shell
                  systems={systems}
                  notify={auth.paired}
                  banner={
                    <>
                      <ConnectionBanner state={conn} paired={auth.paired} offlineRepair={auth.offlineRepair === true} />
                      {auth.paired && !auth.local ? (
                        <>
                          <PushSync />
                          <UpdateBanner />
                          <DesktopUpdateBanner />
                        </>
                      ) : null}
                    </>
                  }
                  pair={<PairView link={link} runtime={runtime} repair={auth.repair} offlineRepair={auth.offlineRepair === true} />}
                />
              </AppWorkChips>
            </SystemsProvider>
          </SystemsContext.Provider>
        </DataProvider>
      </EventHubProvider>
    </RuntimeProvider>
  );
}

/** The static console: creates the runtime once in the browser, registers the service worker, and mounts the shell. */
export function App({
  systems,
  create = createRuntime,
}: {
  systems: readonly SystemManifest[];
  /** Test seam: the runtime factory. */ create?: typeof createRuntime;
}): ReactNode {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The pairing link, read before anything else can move the URL.
  const [link] = useState(() =>
    typeof window === "undefined" || !window.location ? { code: "", tried: false, settled: true } : readPairLink(window.location.search, window.location.hash),
  );
  useEffect(() => {
    let made: Runtime | undefined;
    let gone = false;
    const fail = (error: unknown) => {
      if (!gone) setFailure({ error });
    };
    try {
      const config = readRuntimeConfig();
      registerServiceWorker(config.serviceWorker);
      create(systems, config).then((r) => {
        if (gone) r.dispose();
        else {
          made = r;
          setRuntime(r);
        }
      }, fail);
    } catch (e) {
      fail(e);
    }
    return () => {
      gone = true;
      made?.dispose();
    };
  }, [systems, create, attempt]);
  if (failure)
    return (
      <BootError
        error={failure.error}
        onRetry={() => {
          setFailure(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  if (!runtime) return <EmptyPage title="Wolfpack Console" note="Loading." />;
  return (
    <BootBoundary>
      <Ready runtime={runtime} systems={systems} link={link} />
    </BootBoundary>
  );
}
