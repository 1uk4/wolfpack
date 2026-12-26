import { parseActivityEvent, type PresenceSnapshot } from "@wolfpack/protocol";
import { effectiveWolfColor } from "../model/wolf-color";
import { createPresenceSource } from "../../../shared/activity-feed/presence-source";
import type { EventHub } from "../../../shared/events";
import type { PackThread, PackWolf } from "../api";
import type { PositionMap } from "../model/graph-persistence";
import { LiveOverlay, liveSettingsOf, type OverlayCard, type OverlayHit, type Pt } from "./canvas/live-overlay";
import type { RosterThread } from "../model/live/live-state";
import type { Decision } from "../../../shared/query/kb-decisions";
import type { KbPendingItem } from "../model/live/kb-life";
import type { RendererCallbacks } from "./canvas/map-types";

/** What the overlay needs of the renderer (the real GraphCanvasRenderer fits). */
export interface OverlayHost {
  setOverlay(o: LiveOverlay | null, cbs?: Pick<RendererCallbacks, "onOverlayHover" | "onOverlaySelect">): void;
  setSavedWolves(saved: ReadonlyMap<string, Pt>): void;
  requestRedraw(): void;
}

export interface LiveAttachInput {
  renderer: OverlayHost;
  hub: Pick<EventHub, "subscribe">;
  settings: unknown;
  privateView: boolean;
  wolves: readonly PackWolf[];
  threads: readonly PackThread[];
  /** The saved positions; the `home:<wolf>` and `feature:<id>` ones put the floating wolves and hubs back where they were left. */
  stored: PositionMap;
  /** The hub presence snapshot (`api.activity.presence`): read on attach and after a resync, so wolves already mid-thread show at once. A failed read is ignored: live frames still arrive. */
  presence?: () => Promise<PresenceSnapshot>;
  /** The curator's pending queue (GET /v1/kb/activity, incoming): read on attach and every 20 s, so entries already waiting orbit Home. A failed read changes nothing. */
  pending?: () => Promise<readonly KbPendingItem[]>;
  /** The curator's decisions for a domain (the shared kbActivity query): read for the domains of waiting flights on each memory-promote and on the pending poll, so a decision flies its flight on. A failed read changes nothing. */
  decisions?: (domain: string) => Promise<readonly Decision[]>;
  /** The console's thread rows as of attaching: a re-attach starts with them instead of waiting for the roster to change. */
  rosterThreads?: readonly RosterThread[];
  /** Whether the hub has answered; the roster is sent only then (default true), so with no hub no wolf appears. */
  connected?: boolean;
  /** Each wolf's own colour key (wolf.yaml `color`, as the sidebar shows it); a wolf without one gets its stable palette colour. */
  wolfColors?: Readonly<Record<string, string | undefined>>;
  /** The overlay saves a dropped wolf's place through this. */
  persist: (positions: PositionMap) => void;
  /** A mouse click on a wolf's body: talk to it (true when handled). */
  onTalk?: (wolf: string) => boolean;
  /** The hover / tap card to show (null hides it). `pinned` cards stay until closed. */
  onCard?: (shown: { hit: OverlayHit; card: OverlayCard; pinned: boolean } | null) => void;
  /** A click on a thread, feature or subagent body, or a card's open button: open that thread's page. */
  onOpenThread?: (wolf: string, threadId: string) => void;
  /** A click on an amber ring (or an answer button): attach the chat to that thread. */
  onAnswer?: (wolf: string, threadId: string) => void;
}

/** What the KB activity log's hover names: a flying topic and / or the curator. */
export interface KbFocusInput {
  topicId?: string;
  curator?: boolean;
}

export interface LiveAttachment {
  /** New settings (intensity, fade, motion, privacy); the overlay stays attached. */
  configure(settings: unknown, privateView: boolean): void;
  /** The hub answered (true) or is gone (false): wolves are sent only while connected. */
  setConnected(connected: boolean): void;
  /** The Wolves checklist: only these wolves show on the map; null = all. */
  setWolfFilter(names: readonly string[] | null): void;
  /** The wolves' own colour keys changed. */
  setWolfColors(colors: Readonly<Record<string, string | undefined>>): void;
  /** A fresh roster after the graph is refetched. */
  roster(wolves: readonly PackWolf[], threads: readonly PackThread[]): void;
  /** The console's feature threads (idle ones too): each becomes a hub on its feature's work node. */
  rosterThreads(rows: readonly RosterThread[]): void;
  /** Each thread's checkout (summary `workspace.branch` and `.path`) by thread id. */
  threadCheckouts(map: ReadonlyMap<string, { branch?: string; path?: string }>): void;
  /** The map node the camera flies to for a thread (its feature, else its bound task, else the wolf's domain); null when none is on the map. */
  threadNode(ref: { wolf: string; threadId: string }, has: (nodeId: string) => boolean): string | null;
  /** The card was closed by the owner: hovering shows cards again. */
  closeCard(): void;
  /** Run a card's button (answer attaches the chat, open-thread navigates). */
  runAction(card: OverlayCard): void;
  /** The KB log's hover: ring the flying topic / curator it names (null clears). */
  setKbFocus(f: KbFocusInput | null): void;
  /** Detach, stop its clock and drop the pack.activity subscription, so the hub stops asking for activity frames. */
  stop(): void;
}

/** How often the pending queue is read again (the old graph's timing). */
const PENDING_POLL_MS = 20_000;

const homeAndFeature = (p: PositionMap): Map<string, Pt> =>
  new Map(
    Object.entries(p)
      .filter(([id]) => id.startsWith("home:") || id.startsWith("homeden") || id.startsWith("feature:"))
      .map(([id, pt]) => [id, { x: pt.x, y: pt.y }] as const),
  );

/** Puts the live overlay on the renderer and keeps `pack.activity` subscribed (through the shared hub) until `stop`. */
export function attachLiveOverlay(input: LiveAttachInput): LiveAttachment {
  const { renderer, hub } = input;
  const overlay = new LiveOverlay(() => renderer.requestRedraw());
  overlay.configure(liveSettingsOf(input.settings));
  overlay.setPrivate(input.privateView);
  overlay.onPersist = (p) => input.persist(p);
  // The shared presence source: a failed read retries with a capped delay and on online/focus (the live frames still arrive meanwhile); a resync reads again.
  const source = input.presence
    ? createPresenceSource({ load: input.presence, onSnapshot: (snapshot) => overlay.dispatch({ type: "snapshot", snapshot, now: Date.now() }) })
    : null;
  let connected = input.connected ?? true;
  let colors = input.wolfColors ?? {};
  let last = { wolves: input.wolves, threads: input.threads };
  // The console's own thread rows: the "threads" action replaces the seeded set, so every send carries them with the pack's.
  let rosterRows: readonly RosterThread[] = input.rosterThreads ?? [];
  const sendThreads = () => {
    const packRows: RosterThread[] = last.threads.map((t) => ({
      wolf: t.wolf,
      id: t.id,
      title: t.label,
      ...(t.workNode?.startsWith("work:") ? { bound: { kind: "work-item", id: t.workNode.slice(5) } } : {}),
    }));
    const seen = new Set(rosterRows.map((r) => `${r.wolf}\u0000${r.id}`));
    overlay.dispatch({ type: "threads", threads: [...rosterRows, ...packRows.filter((r) => !seen.has(`${r.wolf}\u0000${r.id}`))], now: Date.now() });
  };
  const roster = (wolves: readonly PackWolf[], threads: readonly PackThread[]) => {
    last = { wolves, threads };
    overlay.setThreadWorkspaces(new Map(threads.flatMap((t) => (t.workspace ? [[t.id, t.workspace] as const] : []))));
    const now = Date.now();
    // The sidebar's colour (the wolf's own key, else its stable palette colour), so none draws neutral.
    overlay.setWolfColors(new Map(wolves.map((w) => [w.name, effectiveWolfColor({ name: w.name, color: colors[w.name] })])));
    overlay.setWolfWorkspaces(new Map(wolves.map((w) => [w.name, w.workspaces] as const)));
    // Wolves wait for the hub's answer: with no hub the graph shows none.
    if (connected) overlay.dispatch({ type: "roster", wolves: wolves.map((w) => w.name), now });
    sendThreads();
  };
  let pinned = false;
  const show = (hit: OverlayHit, isPinned: boolean) => {
    pinned = isPinned;
    input.onCard?.({ hit, card: overlay.cardFor(hit), pinned: isPinned });
  };
  const hide = () => {
    pinned = false;
    input.onCard?.(null);
  };
  renderer.setOverlay(overlay, {
    onOverlayHover: (hit) => {
      if (pinned) return;
      if (hit) show(hit, false);
      else hide();
    },
    onOverlaySelect: (hit, pointerType) => {
      const touch = pointerType === "touch";
      if (hit.item.kind === "kb") return show(hit, false); // a filed entry's summary: a tap shows it, nothing to pin
      if (hit.ring) {
        const t = overlay.needsYouThread(hit.item.wolf, hit.item.threadId);
        if (t) return input.onAnswer?.(t.wolf, t.threadId);
      }
      if (!touch && hit.item.kind === "wolf" && input.onTalk?.(hit.item.wolf)) return;
      if (!touch && (hit.item.kind === "thread" || hit.item.kind === "feature" || hit.item.kind === "subagent") && hit.item.threadId)
        return input.onOpenThread?.(hit.item.wolf, hit.item.threadId);
      show(hit, true);
    },
  });
  renderer.setSavedWolves(homeAndFeature(input.stored));
  overlay.start();
  roster(input.wolves, input.threads);
  source?.start();
  // The pending queue, as the old graph read it: now, then every 20 s (not while the tab is hidden).
  let pendingTimer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  const readDecisions = () => {
    if (!input.decisions) return;
    for (const d of overlay.waitingDomains())
      input.decisions(d).then(
        (items) => {
          if (!stopped) overlay.applyDecisions(items);
        },
        () => {},
      );
  };
  if (input.pending) {
    const read = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      input.pending!()
        .then(
          (items) => {
            if (!stopped) overlay.syncPending(items);
          },
          () => {},
        )
        .then(readDecisions);
    };
    read();
    pendingTimer = setInterval(read, PENDING_POLL_MS);
  }
  const unsubscribe = hub.subscribe(
    "pack.activity",
    (e) => {
      const r = parseActivityEvent((e as { event?: unknown }).event);
      if (!r.ok) return;
      overlay.dispatch({ type: "event", event: r.event, now: Date.now() });
      if (r.event.verb === "memory-promote") readDecisions();
    },
    {
      onResync: () => {
        overlay.dispatch({ type: "resync", now: Date.now() });
        source?.refresh();
      },
    },
  );
  // thread.focus-changed overrides every other source of a thread's workspace. Payload read defensively (flat or under `event`/`data`).
  const unfocus = hub.subscribe("thread.focus-changed", (e) => {
    const o = ((e as { event?: unknown; data?: unknown }).event ?? (e as { data?: unknown }).data ?? e) as { threadId?: unknown; workspace?: unknown };
    if (typeof o.threadId === "string" && typeof o.workspace === "string") overlay.setFocusWorkspace(o.threadId, o.workspace);
  });
  return {
    configure(settings, privateView) {
      overlay.configure(liveSettingsOf(settings));
      overlay.setPrivate(privateView);
    },
    roster,
    setWolfFilter(names) {
      overlay.setWolfFilter(names);
    },
    setConnected(c) {
      if (c === connected) return;
      connected = c;
      roster(last.wolves, last.threads);
    },
    setWolfColors(c) {
      colors = c;
      roster(last.wolves, last.threads);
    },
    rosterThreads: (rows) => {
      rosterRows = rows;
      sendThreads();
    },
    threadCheckouts: (map) => overlay.setThreadCheckouts(map),
    closeCard: () => {
      pinned = false;
    },
    runAction(card) {
      const a = card.action;
      if (!a?.threadId) return;
      if (a.kind === "answer") input.onAnswer?.(a.wolf, a.threadId);
      else input.onOpenThread?.(a.wolf, a.threadId);
    },
    setKbFocus: (f) => overlay.setKbFocus(f && (f.topicId || f.curator) ? { topicId: f.topicId, curator: f.curator } : null),
    threadNode: (ref, has) => overlay.threadFocusId(ref, has),
    stop() {
      stopped = true;
      clearInterval(pendingTimer);
      source?.stop();
      unsubscribe();
      unfocus();
      renderer.setOverlay(null);
      overlay.stop();
    },
  };
}
