"use client";
import { useAdvertiseThread } from "../../../shared/chat-bar/switcher/thread-below";
import { hasWolfColor, wolfColorTokens } from "../../../shared/wolf-color";
import { useFramePresence, useFrameThreads } from "../../../shared/shell/frame-data";
import { OrchestratorMark, wolfHex } from "../../../shared/shell/sidebar-parts";
import { WorkingShimmer } from "../../../shared/ui/working-shimmer";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { ThreadApi } from "../api";
import { useSharedThreadSession } from "../model/session";
import { isHandoffCard } from "../../../shared/chat-bar/rows/handoff";
import { runOpen, toolEntryOf } from "../model/tool-rows";
import { colorLabel, threadAccent, threadCssVars } from "../model/thread-color";
import { createDrafts, type DraftPort } from "../model/drafts";
import { sharedThreadSettings, type SettingsValues } from "../model/thread-settings";
import { THREAD_COLORS, THREAD_COLOR_KEYS, type Attachment, type ModelRow, type ThreadColor } from "@wolfpack/protocol";
import { toggleAllReasoning } from "../../../shared/ui/reasoning";
import { ErrorState } from "../../../shared/ui/states";
import { goTo } from "../../../shared/shell/route-seam";
import { CardDock } from "./card-dock";
import type { DictationEnv } from "../model/dictation";
import { FindBar } from "./find-bar";
import { useThreadPageEffects, usePageDrop } from "./use-thread-page-effects";
import { useAnchor } from "./use-anchor";
import { useThreadFind } from "./use-thread-find";
import { SubagentModalProvider } from "./subagent-modal";
import { OpenerContext, useSubagentModal } from "../model/subagent-opener";
import { useSubagentChildren } from "../model/use-subagent-children";
import { StatusPanel } from "./status-panel";
import { ThreadGitRow } from "./thread-git-row";
import { useThreadContext } from "./use-thread-context";
import { useRefreshOnWolfSettings } from "../../../shared/query/frame-hooks";
import { objectBlocks } from "../model/pins";
import { recordFrame } from "../../../shared/chat-bar/frame-badges";
import { parseFrameDescriptor } from "../../../shared/viewer/view-descriptor";
import { shouldOpenOnArrival, viewArrivals } from "../model/view-arrivals";
import { openView, refreshView } from "../../../shared/viewer/viewer-store";
import { pin, pinView, syncFramePins, syncObjectPins, unpin, unpinView } from "../model/pin-store";
import { applyAgentTaskPin, hideTask, isTaskHidden, lastAgentTaskPin } from "../model/pin-persist";
import { useFeatureRecords } from "../hooks";
import { featureGraphOf } from "../model/feature-progress";
import { viewRoute } from "./view-card";
import { openPanel } from "../model/panel-host";
import { hostAllows, threadHost } from "../../../shared/viewer/viewer-host";
import { viewerLinkTarget } from "../model/viewer-links";
import { useViz } from "./use-viz";
import { hashRoute } from "../../../shared/manifest";
import { OWNER_CLOSED } from "../model/thread-closed";
import { ThreadActionsMenu } from "./thread-actions-menu";
import { RemoveThreadDialog } from "./remove-thread-dialog";
import { useWrite } from "./use-write";
import { isOwnCard } from "./ask/ask-mounts";
import { useFreshStart } from "./fresh-start";
import { Palette, PanelRight, RotateCcw, Trash2, X } from "lucide-react";
import { usePaneHeader, useHasPaneHeader, type PaneAction } from "../../../shared/panes/pane-header";
import { useLayoutOptional, usePaneIndex } from "../../../shared/panes/pane-context";
import { clearDockSlot, setDockSlot } from "../../../shared/chat-bar/dock-slot";
import { getDockedBarSink } from "../../../shared/chat-bar/bar-drop";
import { askDropState, getAskInlineSink, refuseAskDrop, useAskSheetOpen } from "../../../shared/chat-bar/ask-note";
import { dropTarget } from "../model/composer-rules";
import { ThreadHeader } from "./thread-header";
import { ThreadStatus } from "./thread-status";
import { ThreadStats } from "./header/thread-stats";
import { activeChildren } from "../model/children";
import { TurnTimer } from "./header-items";
import { StallNotice } from "./stall-notice";
import { ThreadSkeleton } from "./thread-skeleton";
import { ToolGroup, ToolRow } from "./tool-row";
import { richArtifact } from "./tool-views";
import { Transcript, type ToolRenderItem } from "./transcript";
import { SettledAsk } from "./ask/settled-ask";
import { setPagePendingAsk } from "../../../shared/chat-bar/page-pending";
import { DiagramProvider } from "./cards/diagram-context";
import { PanePanelProvider, usePanelOpen, usePanePanel } from "./panel-host";
import { useTopOffset } from "../../../shared/panes/use-top-offset";
import { Aside, DockStack, HeaderExtras, Overlay, type ThreadPageCtx } from "./extension-points";

const leaveToList = (): void => goTo("#/threads");

const isNotFound = (e: unknown): boolean => {
  const x = e as { status?: unknown; code?: unknown } | null;
  return x?.status === 404 || x?.code === "not_found";
};

/**
 * A thread page: header, transcript, and a dock slot. Reads through the thread data layer (detail, then the live stream).
 * Later rounds fill the slots: R2 transcript paging and session writes, R3 status panel, R4 composer in the dock,
 * R5 cards and objects, R6 find, R7 sub-agents, R10 close, colour picker and context chip.
 */
/** What the composer needs from outside the thread system: where drafts are kept and how a settings change is written. */
export interface ComposerDeps {
  draftPort: DraftPort;
  updateSettings: (id: string, patch: Partial<SettingsValues>) => Promise<unknown>;
  /** The mic, audio and socket for dictation. Absent: no mic. */
  dictationEnv?: DictationEnv;
  /** The hub model catalog (GET /v1/models); the tier picker hints the default model from it. */
  models?: readonly ModelRow[];
}

export function ThreadPage(props: ThreadPageProps): ReactNode {
  // The shell's SubagentHost normally supplies the opener; a page mounted bare (a test, a standalone view) gets its own.
  const hosted = useContext(OpenerContext) !== null;
  return hosted ? (
    <ThreadPageBody {...props} />
  ) : (
    <SubagentModalProvider api={props.api}>
      <ThreadPageBody {...props} />
    </SubagentModalProvider>
  );
}

interface ThreadPageProps {
  api: ThreadApi;
  id: string;
  wolfColor?: string;
  hash?: string;
  /** Catch-up window after a reveal, ms (tests only; default 3000). */ catchUpMs?: number;
  /** Reveal count from the host (0 on first open). */ revealSeq?: number;
  /** False while a host keeps this page mounted but hidden: it touches nothing outside itself. Default true. */ active?: boolean;
  /** Whether the thread is gone (404), reported on each change: the host stops keeping it while true. */ onMissing?: (missing: boolean) => void;
  /** Called once the thread is removed; the default goes back to the thread list. */ onRemoved?: () => void;
}

function ThreadPageBody({
  api,
  id,
  wolfColor,
  hash = "",
  active = true,
  onMissing,
  onRemoved = leaveToList,
  catchUpMs,
  revealSeq,
}: ThreadPageProps): ReactNode {
  const { session, snapshot, retry } = useSharedThreadSession(api, id);
  useAdvertiseThread(id, active);
  // TH-01.31: no fade above the dock while an ask sheet covers it.
  const askCovers = useAskSheetOpen(id);
  const dragging = usePageDrop((files) => {
    // TH-01.29: inline answer, else the docked bar, else the questionnaire note. The sheet can't bind images yet: it says so. With the bar floating elsewhere there is nowhere to drop.
    const bar = getDockedBarSink();
    const t = dropTarget({ ...askDropState(id), bar: bar !== null });
    if (t === "bar") bar?.(files);
    else if (t === "inline") {
      const sink = getAskInlineSink(id);
      if (sink) sink(files);
      else refuseAskDrop(id);
    } else if (t === "note") refuseAskDrop(id);
  }, active);
  const readAttachment = useMemo(() => (api.readAttachment ? (attId: string) => api.readAttachment!(id, attId) : undefined), [api, id]);
  const serverSettings = (snapshot.thread as { settings?: SettingsValues } | null)?.settings;
  // One map of expand state keyed by row key, so a row keeps its state when new rows arrive or it joins a group.
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const setRowOpen = useCallback((key: string, open: boolean) => setOpenRows((o) => (o[key] === open ? o : { ...o, [key]: open })), []);

  // A settled ask is its own transcript item, never folded into a tool group.
  const standalone = useMemo(() => new Set(Object.keys(snapshot.settled)), [snapshot.settled]);
  const find = useThreadFind(snapshot.messages, (key) => setRowOpen(key, true), standalone);
  const anchor = useAnchor(session, snapshot.thread !== null, hash);

  // The colour set on the thread wins; the wolf's colour is the fallback, then the one derived from the id.
  const setColor = (serverSettings as { color?: ThreadColor } | undefined)?.color;
  const accent = useMemo(() => threadAccent(id, setColor ?? wolfColor), [id, setColor, wolfColor]);
  const vars = useMemo(() => threadCssVars(accent), [accent]);
  // The working shimmer wears the wolf's own colour (from the cached wolves list), not the thread accent.
  const { load: presence } = useFramePresence();
  const wolfName = id.split("/")[0];
  const ownWolfHex = presence.status === "ready" ? wolfHex(presence.data.find((w) => w.name === wolfName)?.color) : undefined;
  const blocks = useMemo(() => objectBlocks(snapshot.messages), [snapshot.messages]);
  const boundTask =
    (snapshot.thread as { boundItem?: string; boundWorkItem?: string } | null)?.boundItem ??
    (snapshot.thread as { boundWorkItem?: string } | null)?.boundWorkItem;
  // The hidden-task mark is stored per thread and item (wp.task-pin.hidden.v1), so it survives a reload; the agent's pin({objectId: "task"}) calls share it.
  const [hiddenTick, setHiddenTick] = useState(0);
  const taskHidden = useMemo(() => isTaskHidden(id, boundTask), [id, boundTask, hiddenTick]); // oxlint-disable-line react-hooks/exhaustive-deps
  const pagedPending = snapshot.cards.some((c) => (c.card as { paged?: boolean }).paged === true && !isHandoffCard(c));
  const turnState = snapshot.status;
  useThreadPageEffects({
    id,
    active,
    canvasBg: vars["--wp-canvas-bg"],
    blocks,
    messages: snapshot.messages,
    status: turnState,
    wolf: snapshot.thread?.wolf ?? "",
    boundTask,
    taskHidden,
    pagedPending,
    onTaskPinApplied: () => setHiddenTick((n) => n + 1),
    catchUpMs,
    revealSeq,
  });
  const taskRecords = useFeatureRecords(boundTask, snapshot.status);
  const taskModel = taskRecords.bound ? featureGraphOf(taskRecords.bound, taskRecords.feature ?? null) : null;
  const openTask = (taskId: string) => {
    if (hostAllows(threadHost(snapshot.thread?.wolf ?? "", id), "work") && openPanel("viewer", { kind: "work", id: taskId })) return;
    window.location.hash = hashRoute("/work", { id: taskId });
  };
  // Viz mode (TH-01.36): the transcript, composer and status panel hide while the viewer fills the width. The Aside publishes the mode for the bar.
  const { viz } = useViz(snapshot.thread?.wolf ?? "", id, false);
  const [topRef, top] = useTopOffset(active);
  const [panePanel, paneRef] = usePanePanel(id);
  const rootRef = useCallback(
    (el: HTMLElement | null) => {
      topRef(el);
      paneRef(el);
    },
    [topRef, paneRef],
  );
  // Close and reopen. The stream has no closed event: the detail is read again after each write.
  const write = useWrite();
  const closeInfo = snapshot.thread as { closed?: boolean; closedReason?: string } | null;
  const closed = closeInfo?.closed === true;
  const setClosed = (next: boolean) =>
    write.run(
      async () => {
        await api.update!(id, { closed: next });
        await session.reload();
      },
      next ? "Could not close the thread." : "Could not reopen the thread.",
    );
  const setThreadColor = (color: ThreadColor | null) =>
    write.run(async () => {
      await api.update!(id, { color });
      await session.reload();
    }, "Could not change the colour.");
  const canWrite = typeof api.update === "function";
  const [removing, setRemoving] = useState(false);

  const turnRunning = snapshot.status === "streaming" || snapshot.status === "submitted";
  const listChildren = useMemo(() => (api.listChildren ? (cid: string) => api.listChildren!(cid) : undefined), [api]);
  const { children: kids } = useSubagentChildren(listChildren, id, snapshot.status, turnRunning);
  const { openSubagent } = useSubagentModal();
  const openChildById = (cid: string) => {
    const c = kids.find((k) => k.id === cid);
    if (c) openSubagent(c);
  };
  const ctx: ThreadPageCtx = { api, id, session, snapshot, loaded: snapshot.thread !== null, children: kids };
  const style = {
    "--thread-top": `${top}px`,
    "--thread-accent": vars["--thread-accent"],
    "--thread-accent-foreground": vars["--thread-accent-foreground"],
  } as CSSProperties;
  const loaded = snapshot.thread !== null;
  const { loadError } = snapshot;
  const missing = !loaded && isNotFound(loadError);
  useEffect(() => {
    onMissing?.(missing);
  }, [missing]); // oxlint-disable-line react-hooks/exhaustive-deps

  // In a pane the standard header carries the thread: status (wolf, model, working/idle, git), actions (find, menu) and the status panel (in the page body).
  // A phone header hides the second row, so there the panel stays in the page body, above the transcript, where the old phone layout had it.
  const inPane = useHasPaneHeader();
  // First paint: the title comes from the id and the wolf, working/idle from the thread list the sidebar reads; the transcript's own state takes over once it loads.
  const { load: threadList } = useFrameThreads();
  const listed = threadList.status === "ready" ? threadList.data.find((t) => t.id === id) : undefined;
  const isHome = (snapshot.thread?.kind ?? listed?.kind) === "home" || id.endsWith("/home");
  const headTitle = isHome ? (snapshot.thread?.wolf ?? wolfName ?? "Thread") : (snapshot.thread?.title ?? listed?.title ?? "Thread");
  const working = loaded ? turnRunning || snapshot.thread?.status === "busy" : listed?.status === "busy";
  const markHex = ownWolfHex ?? (hasWolfColor(wolfColor) ? wolfColorTokens(wolfColor).dark.accent : undefined);
  const lead = working ? (
    <WorkingShimmer size="inline" color={markHex ?? accent.hex} />
  ) : isHome ? (
    <OrchestratorMark hex={markHex} />
  ) : (
    <span data-testid="thread-mark" className="inline-flex shrink-0">
      <WorkingShimmer size="inline" working={false} color={markHex ?? accent.hex} />
    </span>
  );
  // The empty box the floating chat bar docks into (it becomes this page's composer while this pane is focused and shows its thread).
  const layoutNow = useLayoutOptional();
  const paneIndex = usePaneIndex();
  const paneId = layoutNow && paneIndex !== null ? (layoutNow.layout.panes[paneIndex]?.id ?? null) : null;
  const mySlot = useRef<HTMLElement | null>(null);
  // Only the shown page offers its slot; a hidden one takes back only a slot that is still its own, so it never clears the shown page's.
  const dockRef = useCallback(
    (el: HTMLElement | null) => {
      if (!paneId) return;
      if (el && active) {
        mySlot.current = el;
        setDockSlot(paneId, el);
      } else if (!el) {
        clearDockSlot(paneId, mySlot.current);
        mySlot.current = null;
      }
    },
    [paneId, active],
  );
  // SH-11.7 / SH-11.15: a plain click on a KB or work link (or a work-id chip) in the transcript opens the viewer; the capture phase runs before the chip's own tap handler.
  const openLinkInViewer = (e: React.MouseEvent<HTMLElement>) => {
    const a = (e.target as HTMLElement | null)?.closest?.("a[href]");
    const wolfName = snapshot.thread?.wolf;
    if (!a || !wolfName) return;
    const target = viewerLinkTarget(a.getAttribute("href"), e, threadHost(wolfName, id));
    if (target && openPanel("viewer", target)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const { context: threadContext, refresh: refreshContext } = useThreadContext(
    api,
    id,
    `${turnRunning ? "run" : "idle"}:${snapshot.connection}:${snapshot.contextRev}`,
  );
  useRefreshOnWolfSettings(wolfName, refreshContext);
  const statusPanel =
    loaded && !viz ? (
      <StatusPanel
        key={id}
        threadId={id}
        feature={taskModel ?? null}
        objects={blocks}
        {...(boundTask ? { boundTask } : {})}
        {...(taskRecords.bound?.title ? { boundTitle: taskRecords.bound.title } : {})}
        taskHidden={taskHidden}
        onHideTask={() => {
          hideTask(id, boundTask);
          setHiddenTick((n) => n + 1);
        }}
        onOpenWork={openTask}
        onOpenView={(kind, vid) => {
          if (!hostAllows(threadHost(snapshot.thread?.wolf ?? "", id), kind)) return;
          if (openPanel("viewer", { kind, id: vid })) return;
          const r = viewRoute({ kind, id: vid });
          if (r) window.location.hash = r;
        }}
        gitRow={<ThreadGitRow ctx={{ id, snapshot }} />}
      />
    ) : null;
  const menu =
    loaded && canWrite ? (
      <ThreadActionsMenu
        closed={closed}
        canReopen={closeInfo?.closedReason === OWNER_CLOSED}
        disabled={write.busy}
        onClose={() => void setClosed(true)}
        onReopen={() => void setClosed(false)}
        {...(api.remove ? { onRemove: () => setRemoving(true) } : {})}
        onColor={(c) => void setThreadColor(c)}
        color={setColor}
      />
    ) : null;
  const [panelOpen, setPanelOpenState] = usePanelOpen(panePanel);
  const panelItems: PaneAction[] = loaded
    ? [{ id: "side-panel", label: "Side panel", icon: PanelRight, checked: panelOpen, onSelect: () => setPanelOpenState(!panelOpen) }]
    : [];
  // In the two-pane menu the thread's own actions are items too (Colour is a radio submenu).
  if (loaded && canWrite) {
    if (!closed) panelItems.push({ id: "close", label: "Close thread", icon: X, disabled: write.busy, menuOnly: true, onSelect: () => void setClosed(true) });
    else if (closeInfo?.closedReason === OWNER_CLOSED)
      panelItems.push({ id: "reopen", label: "Reopen", icon: RotateCcw, disabled: write.busy, menuOnly: true, onSelect: () => void setClosed(false) });
    panelItems.push({
      id: "colour",
      label: "Colour",
      icon: Palette,
      disabled: write.busy,
      menuOnly: true,
      onSelect: () => {},
      radio: {
        value: setColor ?? "auto",
        options: [...THREAD_COLOR_KEYS.map((k) => ({ value: k, label: colorLabel(k), swatch: THREAD_COLORS[k] })), { value: "auto", label: "Automatic" }],
        onChange: (v) => void setThreadColor(v === "auto" ? null : (v as ThreadColor)),
      },
    });
    if (api.remove) panelItems.push({ id: "remove", label: "Remove…", icon: Trash2, menuOnly: true, onSelect: () => setRemoving(true) });
  }
  const fresh = useFreshStart({
    api,
    id,
    wolf: snapshot.thread?.wolf ?? wolfName ?? "",
    home: isHome,
    messages: snapshot.messages,
    busy: turnRunning,
    compacting: threadContext?.compacting === true,
    asked: snapshot.cards.some((c) => isOwnCard(c, id)),
  });
  const head = snapshot.thread as { kind?: string; parentThreadId?: string; turnStartedAt?: string } | null;
  const statsKind = head?.parentThreadId || head?.kind === "subagent" ? "helper" : isHome ? "home" : "feature";
  const questions = snapshot.cards.filter((c) => !isHandoffCard(c)).reduce((n, c) => n + c.card.fields.length, 0);
  usePaneHeader(
    inPane && active
      ? {
          title: headTitle,
          leading: lead,
          status: (
            <ThreadStatus
              threadId={id}
              working={working}
              activity={snapshot.activity}
              state={snapshot.connection}
              facts={{
                turnStartedAt: head?.turnStartedAt ?? listed?.turnStartedAt,
                compacting: threadContext?.compacting === true,
                questions,
                needsYou: (loaded ? snapshot.thread?.status : listed?.status) === "needs-you",
              }}
            />
          ),
          ...(loaded
            ? {
                stats: (
                  <ThreadStats
                    key={id}
                    threadId={id}
                    wolf={snapshot.thread?.wolf ?? wolfName ?? ""}
                    kind={statsKind}
                    context={threadContext}
                    tasks={taskModel ?? null}
                    helpers={activeChildren(kids)}
                    turnRunning={turnRunning}
                    fresh={fresh.button}
                    mergeTarget={(snapshot.thread as { mergeTarget?: string } | null)?.mergeTarget ?? listed?.mergeTarget}
                    {...(api.compact
                      ? {
                          onCompact: async () => {
                            await api.compact!(id);
                            await refreshContext();
                          },
                        }
                      : {})}
                  />
                ),
              }
            : {}),
          items: panelItems,
          actions: menu,
        }
      : {},
  );

  // The page draws the tool rows: it owns their expand state (R3).
  const renderTool = useCallback(
    (m: { id: string }, item: ToolRenderItem): ReactNode => {
      const tool = (t: { key: string; part: Parameters<typeof toolEntryOf>[0] }) => {
        const key = `${m.id}:${t.key}`;
        // A closed ask is a record of what was said, not a tool row (TH-01.25, TH-12.8).
        const settled = t.part.toolCallId ? snapshot.settled[t.part.toolCallId] : undefined;
        if (settled) return <SettledAsk key={key} call={settled} {...(api.diagramUrl ? { diagramUrl: (d: string) => api.diagramUrl!(id, d) } : {})} />;
        return (
          <ToolRow
            key={key}
            threadId={id}
            entry={toolEntryOf(t.part)}
            open={runOpen(openRows, key)}
            onOpenChange={(o) => setRowOpen(key, o)}
            artifact={richArtifact(t.part)}
          />
        );
      };
      if (item.kind === "tool") return tool(item);
      const key = `${m.id}:${item.key}`;
      return (
        <ToolGroup key={key} entries={item.entries} open={runOpen(openRows, key, `${m.id}:${item.items[0]!.key}`)} onOpenChange={(o) => setRowOpen(key, o)}>
          {item.items.map(tool)}
        </ToolGroup>
      );
    },
    [openRows, snapshot.settled, api, id, setRowOpen],
  );

  let body: ReactNode;
  if (!loaded && loadError) {
    body = isNotFound(loadError) ? (
      <p className="p-6 text-sm text-muted-foreground">Thread not found. It may have been removed.</p>
    ) : (
      <ErrorState message="Could not load this thread." onRetry={retry} />
    );
  } else if (!loaded) {
    body = <ThreadSkeleton />;
  } else {
    body = (
      <Transcript
        threadId={id}
        messages={snapshot.messages}
        hasMore={snapshot.hasMore}
        loadingEarlier={snapshot.loadingEarlier}
        earlierCount={snapshot.earlierCount}
        loadEarlier={() => session.loadEarlier()}
        renderTool={renderTool}
        standalone={standalone}
        readAttachment={readAttachment}
        revealed={find.revealed}
        flashId={anchor.flashId}
        subagents={kids}
        active={active}
        onOpenChild={openChildById}
      >
        {anchor.notice && (
          <p role="status" className="text-sm text-muted-foreground">
            {anchor.notice}
          </p>
        )}
        {snapshot.note && (
          <p role="status" className="text-sm text-muted-foreground">
            {snapshot.note}
          </p>
        )}
        {snapshot.error && (
          <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
            <span className="min-w-0 flex-1">{snapshot.error.message}</span>
            <button
              type="button"
              aria-label="Dismiss error"
              data-testid="error-dismiss"
              onClick={session.dismissError}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded hover:bg-muted"
            >
              <X className="size-4" aria-hidden />
            </button>
          </p>
        )}
      </Transcript>
    );
  }

  return (
    <DiagramProvider>
      <PanePanelProvider value={panePanel}>
        <section
          ref={rootRef}
          data-testid="thread-page"
          style={style}
          data-dragging={dragging || undefined}
          className={`relative flex h-[calc(var(--dvh)-var(--thread-top)-var(--tab-bar-h))] min-h-0 flex-col md:h-[calc(var(--dvh)-var(--thread-top))] ${dragging ? "ring-2 ring-inset ring-(color:--thread-accent)" : ""}`}
        >
          {!inPane && (
            <ThreadHeader
              title={headTitle}
              leading={lead}
              working={working}
              state={snapshot.connection}
              timer={<TurnTimer ctx={ctx} />}
              {...(loaded
                ? {
                    actions: (
                      <>
                        <HeaderExtras ctx={ctx} />
                        {menu}
                      </>
                    ),
                  }
                : {})}
            />
          )}
          {api.remove && (
            <RemoveThreadDialog
              open={removing}
              wolf={snapshot.thread?.wolf}
              title={snapshot.thread?.title ?? ""}
              remove={() => api.remove!(id)}
              onCancel={() => setRemoving(false)}
              onRemoved={() => {
                setRemoving(false);
                onRemoved();
              }}
            />
          )}
          {write.error && (
            <p role="alert" className="px-4 py-1 text-sm text-destructive">
              {write.error}
            </p>
          )}
          {find.open && (
            <FindBar
              query={find.query}
              onQuery={find.setQuery}
              count={find.count}
              index={find.index}
              onStep={find.step}
              onClose={find.close}
              inputRef={find.inputRef}
            />
          )}
          <div className="flex min-h-0 flex-1">
            <div
              data-testid="thread-column"
              onClickCapture={openLinkInViewer}
              hidden={viz}
              className={viz ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col overflow-clip"}
            >
              {/* The status panel floats over the top of the transcript with no band behind it (owner, 2026-12-09); the transcript pads its top by --status-offset so the first message clears the collapsed card. */}
              <div
                data-testid="thread-content"
                className="relative flex min-h-0 flex-1 flex-col overflow-clip"
                style={statusPanel ? ({ "--status-offset": "3.5rem" } as CSSProperties) : undefined}
              >
                {statusPanel && (
                  <div data-testid="status-column" className="pointer-events-none absolute inset-x-0 top-0 z-10 flex min-w-0 flex-col">
                    {statusPanel}
                  </div>
                )}
                {body}
              </div>
              <div
                data-testid="thread-dock"
                data-fade={askCovers ? "none" : "4rem"}
                className={`relative flex min-h-0 flex-col${askCovers ? "" : " before:pointer-events-none before:absolute before:inset-x-0 before:-top-16 before:h-16 before:bg-linear-to-t before:from-background before:to-transparent"}`}
              >
                <StallNotice ctx={ctx} working={working} compacting={threadContext?.compacting === true} />
                {fresh.row}
                <CardDock cards={snapshot.cards} threadId={id} session={session} onAnswer={session.answerCard} onSkip={session.skipCard} />
                <DockStack ctx={ctx} />
                <div ref={dockRef} data-testid="thread-dock-slot" className="flex min-h-0 flex-col" />
              </div>
            </div>
            <Aside ctx={ctx} />
          </div>
          <Overlay ctx={ctx} />
        </section>
      </PanePanelProvider>
    </DiagramProvider>
  );
}
