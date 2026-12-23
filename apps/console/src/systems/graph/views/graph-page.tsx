"use client";
import { motionEnabled } from "../../../shared/ui/motion";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRuntime } from "../../../shared/app/app";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import type { PositionsPref } from "../api";
import { graphPrefsFor, useBranchTrees, useGraph, useGraphGroups, useDecisionsReader, usePendingReader, usePresenceReader } from "../hooks";
import type { Camera, PositionMap } from "../model/graph-persistence";
import type { GraphCanvasRenderer } from "./canvas/graph-canvas";
import { threadHref } from "../../../shared/graph-bridge";
import { LiveCard, type ShownCard } from "./live-card";
import { attachLiveOverlay, type LiveAttachment } from "./live-attach";
import { GraphFrame } from "./graph-frame";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";
import { GraphView } from "./graph-view";
import { focusNode, focusParam, hashWithoutParam } from "./focus-node";
import { FOCUS_THREAD_EVENT, parseFocusThread, type FocusThreadRef } from "../model/live/focus-thread";
import { LiveErrorBoundary } from "./live-error-boundary";
import { threadsByWolf, useAttachedThread } from "../../../shared/chat-bar/attached-thread";
import { useFramePresence, useFrameThreads } from "../../../shared/shell/frame-data";
import { rosterThreadsOf } from "../model/live/roster";
import { talkToWolf } from "../model/live/live-talk";
import { kbdEventForAction } from "../../../shared/graph-bridge";
import { useRenderSettings } from "./use-render-settings";
import { usePanelViews } from "../../../shared/panels";
import { KnowledgeDock } from "./knowledge-dock";
import { bindKbHover } from "./kb-hover-bind";
import { panelSelection, selectionHref, threadAddress } from "../model/panel-selection";
import { graphItemOf, graphViewerHost, openGraphItem } from "../model/open-graph-item";
import { GraphViewerPanes } from "./graph-viewer-panes";
import { replayBus } from "../model/replay-bus";
import { useIsWide } from "../../../shared/ui/use-media";
import { hostStoreArgs } from "../../../shared/viewer/viewer-host";
import { useViewer } from "../../../shared/viewer/viewer-store";
import { branchNodeTarget, workSuffix } from "../model/branch-canvas";

const VIEWER_ARGS = hostStoreArgs(graphViewerHost);
const FOCUS_RING_MS = 4000;
const MISSING_NOTICE_MS = 4000;
/** Window focus and a resync read the map again after this quiet gap. */
const REFETCH_DEBOUNCE_MS = 500;
/** A thread's node may not be on the map yet (or the canvas not sized): the camera move is tried this often for this long. */
const THREAD_TRY_MS = 16;
const THREAD_TRIES = 240;

/** No wolf can read the knowledge base right now: the page says so in an empty state, not as a failure. */
function isKbUnavailable(e: { code: string; status?: number }): boolean {
  return e.code === "unavailable" || e.code === "machine_offline" || e.status === 503;
}

/** Drops a link parameter from the address. replaceState fires no hashchange, so the hash-query readers are told by hand. */
function dropParam(name: string): void {
  const next = hashWithoutParam(window.location.hash || "#/kb", name);
  if (typeof window.history?.replaceState === "function") {
    window.history.replaceState(null, "", next);
    window.dispatchEvent(new window.Event("hashchange"));
  } else window.location.hash = next;
}

const NO_STORED: PositionsPref = { positions: {}, camera: null };

/** The graph page: the KB map on the SDK, refetched on graph.changed, with settings, positions and camera kept in the hub prefs. */
export function GraphPage() {
  const rt = useRuntime();
  const map = useGraph();
  const data = map.data ?? null;
  const wsIds = useMemo(() => (data?.workspaces ?? []).map((w) => w.id), [data?.workspaces]);
  const branches = useBranchTrees(wsIds.length === 0 ? [] : wsIds).data;
  const branchesRef = useRef(branches);
  branchesRef.current = branches;
  const err = data === null && map.error !== null ? map.error : null;
  const readPresence = usePresenceReader();
  const readPending = usePendingReader();
  const readDecisions = useDecisionsReader();

  const prefs = useMemo(() => graphPrefsFor(rt.client), [rt]);
  const { settings, changeSettings } = useRenderSettings(prefs);
  const { groups, changeGroups } = useGraphGroups();
  const [stored, setStored] = useState<PositionsPref | null>(null);
  useEffect(() => {
    let gone = false;
    // Unreadable positions: lay out fresh. Nothing is written until the key reads (the cell retries the read before any write).
    void prefs.loadPositions().then(
      (p) => {
        if (!gone) setStored(p);
      },
      () => {
        if (!gone) setStored(NO_STORED);
      },
    );
    return () => {
      gone = true;
    };
  }, [prefs]);

  // The live overlay: attached while the map exists and the overlay setting is on, so pack.activity is subscribed exactly that long.
  const [renderer, setRenderer] = useState<GraphCanvasRenderer | null>(null);
  const latest = useRef({ data, settings, stored });
  const attached = useAttachedThread();
  const attachedRef = useRef(attached);
  attachedRef.current = attached;
  latest.current = { data, settings, stored };
  const attachment = useRef<LiveAttachment | null>(null);
  const [card, setCard] = useState<ShownCard | null>(null);
  const liveOn = settings.live.enabled;
  // Wolves wait for the hub's answer; their colours are the sidebar's (the roster's wolf.yaml keys).
  const connected = useSyncExternalStore(
    rt.connection.subscribe,
    () => rt.connection.get().status === "connected",
    () => false,
  );
  // The roster and colours come from the frame's data: no AttachedThreadProvider sits above this page (only the chat bar has one).
  const frameThreads = useFrameThreads().load;
  const framePresence = useFramePresence().load;
  const frameWolves = useMemo(() => (framePresence.status === "ready" ? framePresence.data : []), [framePresence]);
  const wolfColors = useMemo(() => Object.fromEntries(frameWolves.map((w) => [w.name, w.color] as const)), [frameWolves]);
  const frameRoster = useMemo(
    () =>
      frameThreads.status === "ready"
        ? threadsByWolf(
            frameThreads.data,
            frameWolves.map((w) => ({ name: w.name, status: w.online ? ("online" as const) : ("offline" as const) })),
          )
        : {},
    [frameThreads, frameWolves],
  );
  const checkouts = useMemo(
    () =>
      new Map(
        (frameThreads.status === "ready" ? frameThreads.data : []).flatMap((t) =>
          t.workspace ? [[t.id, { branch: t.workspace.branch, path: t.workspace.path }] as const] : [],
        ),
      ),
    [frameThreads],
  );
  useEffect(() => {
    attachment.current?.threadCheckouts(checkouts);
  }, [checkouts, renderer, liveOn]);
  const rosterAll = rosterThreadsOf(frameRoster);
  const rosterKey = rosterAll.map((t) => `${t.wolf}\u0001${t.id}\u0001${t.closed ? 1 : 0}\u0001${t.title}\u0001${t.openerThreadId ?? ""}`).join("\u0000");
  const rosterRows = useMemo(() => rosterAll, [rosterKey]); // oxlint-disable-line react-hooks/exhaustive-deps
  const replayNames = useRef<readonly string[] | null>(null);
  const sent = useRef({ connected, wolfColors, rosterRows });
  sent.current = { connected, wolfColors, rosterRows };
  useEffect(() => {
    if (!renderer || !liveOn) return;
    const cur = latest.current;
    const a = attachLiveOverlay({
      renderer,
      hub: rt.hub,
      settings: cur.settings,
      privateView: cur.settings.privateView,
      rosterThreads: sent.current.rosterRows,
      connected: sent.current.connected,
      wolfColors: sent.current.wolfColors,
      wolves: cur.data?.wolves ?? [],
      threads: cur.data?.threads ?? [],
      stored: cur.stored?.positions ?? {},
      persist: (p) => {
        void prefs.commitPositions(p);
      },
      presence: readPresence,
      pending: readPending,
      decisions: readDecisions,
      onCard: setCard,
      onOpenThread: (wolf, id) => goTo(threadHref(wolf, id)),
      onAnswer: (wolf, id) => {
        const a = attachedRef.current;
        if (a) a.attach({ wolf, threadId: id });
        else goTo(threadHref(wolf, id));
      },
      onTalk: (wolf) => {
        const a = attachedRef.current;
        return (
          talkToWolf(wolf, {
            threads: a?.threads,
            attach: a ? (r) => a.attach(r) : undefined,
            focusComposer: () => window.dispatchEvent(new CustomEvent(kbdEventForAction("focus-chat-bar"))),
            navigate: (h) => goTo(h),
          }) !== "none"
        );
      },
    });
    attachment.current = a;
    return () => {
      attachment.current = null;
      a.stop();
      setCard(null);
    };
  }, [renderer, liveOn, rt.hub, readPresence, readPending, readDecisions, prefs]);
  useEffect(() => {
    attachment.current?.setWolfFilter(settings.wolves);
    renderer?.setWolfFilter(settings.wolves);
  }, [settings.wolves, renderer, liveOn]);
  useEffect(() => {
    attachment.current?.setConnected(connected);
  }, [connected, renderer, liveOn]);
  useEffect(() => {
    attachment.current?.setWolfColors(wolfColors);
  }, [wolfColors, renderer, liveOn]);
  useEffect(() => {
    attachment.current?.configure(settings, settings.privateView);
  }, [settings]);
  useEffect(() => {
    attachment.current?.roster(data?.wolves ?? [], data?.threads ?? []);
  }, [data]);
  // Feature threads come from the console's thread roster (the hub graph lists none); re-sent when it or the attachment changes.
  // Keyed like the old live layer: re-sent only when a row's identity, state or title changes.
  useEffect(() => {
    attachment.current?.rosterThreads(rosterRows);
  }, [rosterRows, renderer, liveOn]);

  // `?focus=<node id>` (Activity rows and its panel link here): centre and ring the node once the map holds it, once per link.
  const focus = focusParam(`#?${useHashQuery().toString()}`);
  const focused = useRef<string | null>(null);
  const hasData = data !== null;
  useEffect(() => {
    if (focus === null) {
      focused.current = null;
      return;
    }
    if (!renderer || !hasData || focused.current === focus) return;
    // A beat for the first layout pass, so the node has a place to fly to.
    let ring: ReturnType<typeof setTimeout> | undefined;
    const t = setTimeout(() => {
      const reduced = !motionEnabled();
      if (!focusNode(renderer, focus, !reduced)) return;
      focused.current = focus;
      ring = setTimeout(() => renderer.setOverlayHighlight(null), FOCUS_RING_MS);
    }, 250);
    return () => {
      clearTimeout(t);
      clearTimeout(ring);
    };
  }, [renderer, hasData, focus]);

  // The KB log's hover rings the wolf, node and section it names.
  useEffect(() => (renderer ? bindKbHover(renderer, () => attachment.current) : undefined), [renderer]);

  // Coming back to the window reads the map again (debounced); the map is otherwise kept fresh by graph.changed.
  // React Query's refetch cancels a read in flight and starts again, so the focus read is skipped while one runs (a graph.changed read or an earlier focus read already answers it).
  const refreshRef = useRef(() => Promise.resolve());
  refreshRef.current = () => (map.isFetching ? Promise.resolve() : map.refresh());
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const onFocus = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        void refreshRef.current();
      }, REFETCH_DEBOUNCE_MS);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      clearTimeout(t);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // A thread to fly to: `?focusThread=<wolf>/<thread>` (cleared once it has flown) or the chat bar's window event.
  const [threadRef, setThreadRef] = useState<FocusThreadRef | null>(null);
  const threadParam = useHashQuery().get("focusThread");
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    const ref = parseFocusThread(threadParam);
    if (ref) setThreadRef(ref);
  }, [threadParam]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<FocusThreadRef | undefined>).detail;
      if (d?.wolf && d.threadId) setThreadRef({ wolf: d.wolf, threadId: d.threadId });
    };
    window.addEventListener(FOCUS_THREAD_EVENT, on);
    return () => window.removeEventListener(FOCUS_THREAD_EVENT, on);
  }, []);
  useEffect(() => {
    if (!threadRef || !renderer) return;
    let tries = 0;
    let t: ReturnType<typeof setTimeout> | undefined;
    const reduced = !motionEnabled();
    const attempt = () => {
      const id = attachment.current?.threadNode(threadRef, (n) => renderer.nodesOnMap([n]).has(n)) ?? null;
      if (id && renderer.focusOn([id], 3, !reduced)) {
        setThreadRef(null);
        if (threadParam !== null) dropParam("focusThread");
        return;
      }
      if (++tries >= THREAD_TRIES) {
        // The node never showed: say so like a missing `?focus=` node does, and drop the parameter.
        setThreadRef(null);
        setMissing(true);
        if (threadParam !== null) dropParam("focusThread");
        return;
      }
      t = setTimeout(attempt, THREAD_TRY_MS);
    };
    attempt();
    return () => clearTimeout(t);
  }, [threadRef, renderer, threadParam]);

  // A link to a node the map does not hold: say so for a few seconds, and drop the parameter from the address.
  const nodeIds = data?.kb.nodes;
  const missed = useRef<string | null>(null);
  useEffect(() => {
    if (focus === null || !nodeIds || map.isFetching) {
      if (focus === null) missed.current = null;
      return;
    }
    if (missed.current === focus || nodeIds.some((n) => n.id === focus)) return;
    missed.current = focus;
    setMissing(true);
    dropParam("focus");
  }, [focus, nodeIds, map.isFetching]);
  useEffect(() => {
    if (!missing) return;
    const t = setTimeout(() => setMissing(false), MISSING_NOTICE_MS);
    return () => clearTimeout(t);
  }, [missing]);

  const commitPositions = useCallback(
    (p: PositionMap) => {
      void prefs.commitPositions(p);
    },
    [prefs],
  );
  const commitCamera = useCallback(
    (c: Camera) => {
      void prefs.commitCamera(c);
    },
    [prefs],
  );
  const open = useCallback((href: string) => {
    goTo(href);
  }, []);

  // The docked panel (Knowledge, Memory, Activity): closed by default, opened explicitly, closable, reopened with a header button.
  const panelViews = usePanelViews(rt.client.prefs, "knowledge");
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const panelOpen = userOpen ?? false;
  const [selected, setSelected] = useState<string | null>(null);
  // The replayer's fires are an overlay on the canvas: nothing underneath dims or changes.
  useEffect(() => {
    if (!renderer) return;
    return replayBus.subscribe((ids, wolf) => renderer.fire(ids, wolf));
  }, [renderer]);
  // While a batch plays with Live off the wolves it names show dimly, so a dot has a start point.
  useEffect(() => {
    if (!renderer) return;
    const colorMap = () => new Map(Object.entries(sent.current.wolfColors).flatMap(([n, c]) => (c ? [[n, c] as const] : [])));
    const off = replayBus.subscribeWolves((names) => {
      replayNames.current = names;
      renderer.setReplayWolves(names, colorMap());
    });
    return () => {
      off();
      replayNames.current = null;
      renderer.setReplayWolves(null);
    };
  }, [renderer]);
  // Colours that change while replay wolves show are sent again.
  useEffect(() => {
    if (renderer && replayNames.current)
      renderer.setReplayWolves(replayNames.current, new Map(Object.entries(wolfColors).flatMap(([n, c]) => (c ? [[n, c] as const] : []))));
  }, [renderer, wolfColors]);
  // On a phone a viewer pane is a full sheet: opening one lowers the dock so it does not cover the pane.
  const wide = useIsWide();
  const viewerOpen = useViewer(...VIEWER_ARGS).open;
  useEffect(() => {
    if (!wide && viewerOpen) setUserOpen(false);
  }, [wide, viewerOpen]);
  // On a phone the dock sheet covers the map: when a replay starts firing it drops to its short peek, so the nerves show above it (the grabber raises it again).
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    let on = false;
    const offFire = replayBus.subscribe(() => {
      if (!on && !wide) setPeek(true);
      on = true;
    });
    const offStop = replayBus.subscribeWolves((names) => {
      if (names === null) on = false;
    });
    return () => {
      offFire();
      offStop();
    };
  }, [wide]);
  useEffect(() => {
    if (!panelOpen) setPeek(false);
  }, [panelOpen]);
  const hashQuery = useHashQuery();
  const queryRef = useRef(hashQuery);
  queryRef.current = hashQuery;
  // `?focus=<id>` also selects the node, so a KB entry opens in the Knowledge tab (once per link).
  const selectedFor = useRef<string | null>(null);
  useEffect(() => {
    if (focus === null) {
      selectedFor.current = null;
      return;
    }
    if (selectedFor.current === focus) return;
    selectedFor.current = focus;
    setSelected(focus);
    setUserOpen(true);
  }, [focus]);
  // A node picked on the graph opens its entry in the Knowledge tab (switching to it); the selection lives here, so a tab switch keeps it.
  // The canvas reports no modifiers: the last pointer-down's Cmd/Ctrl decides between reusing the pane and adding one.
  const modifier = useRef(false);
  useEffect(() => {
    const on = (e: PointerEvent) => {
      modifier.current = e.metaKey || e.ctrlKey;
    };
    window.addEventListener("pointerdown", on, true);
    return () => window.removeEventListener("pointerdown", on, true);
  }, []);
  const pick = useCallback((id: string | null) => {
    setSelected(id);
    if (!id) return;
    const item = graphItemOf(id);
    if (item) {
      openGraphItem(item, { newPane: modifier.current });
      return;
    }
    const hit = branchNodeTarget(id, branchesRef.current ?? {});
    if (id.startsWith("br:") || id.startsWith("facs:")) {
      // A branch node, or the Workspace node standing for the home branch: its live thread, else its work item's entry; the branch itself has no card.
      if (hit && "thread" in hit) goTo(threadAddress(hit.thread));
      else if (hit) {
        setUserOpen(true);
        const h = selectionHref(`work:${workSuffix(hit.work)}`, queryRef.current);
        if (h) goTo(h);
      }
      return;
    }
    setUserOpen(true);
    const href = selectionHref(id, queryRef.current);
    if (href) goTo(href);
  }, []);
  // An entry or Activity line picked in the panel focuses and rings its node; a node the layers hide still opens the entry (focusNode returns false).
  const focusFromPanel = useCallback(
    (id: string) => {
      const next = panelSelection(id);
      setSelected(next);
      if (next && renderer) focusNode(renderer, next, motionEnabled());
    },
    [renderer],
  );

  return (
    <GraphFrame>
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col md:min-w-[max(20rem,30%)]">
          {data ? (
            <div className="relative min-h-0 flex-1">
              <LiveCard
                shown={card && liveOn ? card : null}
                onClose={() => {
                  attachment.current?.closeCard();
                  setCard(null);
                }}
                onAction={(c) => {
                  attachment.current?.runAction(c);
                  attachment.current?.closeCard();
                  setCard(null);
                }}
              />
              <GraphView
                wolves={data.wolves.map((w) => w.name)}
                graph={data.kb}
                settings={settings}
                changeSettings={changeSettings}
                groups={groups}
                workspaces={data.workspaces}
                branches={branches}
                changeGroups={changeGroups}
                stored={stored}
                commitPositions={commitPositions}
                commitCamera={commitCamera}
                onRenderer={setRenderer}
                onOpen={open}
                docked
                onOpenPanel={!panelOpen && panelViews.length > 0 ? () => setUserOpen(true) : undefined}
                selectedId={selected}
                onSelect={pick}
              />
            </div>
          ) : null}
          {!data && !err ? <LoadingState label="Loading the knowledge graph…" /> : null}
          {!data && err && isKbUnavailable(err) ? <EmptyState title="Knowledge graph unavailable" hint={err.message} /> : null}
          {!data && err && !isKbUnavailable(err) ? (
            <ErrorState
              message="Couldn't load the knowledge graph"
              onRetry={() => {
                void map.refresh();
              }}
            />
          ) : null}
          {missing ? (
            <div
              role="status"
              className="absolute left-1/2 top-16 z-20 -translate-x-1/2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-foreground shadow-lg"
            >
              That item isn't in the graph.
            </div>
          ) : null}
          {data && map.error ? (
            <div className="absolute bottom-3 left-3 z-20 flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-muted-foreground shadow-lg">
              <span>Couldn't refresh the graph: {map.error.message}</span>
              <button
                type="button"
                onClick={() => {
                  void map.refresh();
                }}
                className="min-h-11 min-w-11 rounded-md border border-border px-3 hover:bg-accent"
              >
                Retry
              </button>
            </div>
          ) : null}
        </div>
        <GraphViewerPanes />
        <KnowledgeDock
          peek={peek && !wide}
          onPeekToggle={() => setPeek((p) => !p)}
          views={panelViews}
          open={panelOpen}
          onClose={() => setUserOpen(false)}
          focusNode={selected}
          onFocusNode={focusFromPanel}
          threads={data?.threads ?? []}
        />
      </div>
    </GraphFrame>
  );
}
