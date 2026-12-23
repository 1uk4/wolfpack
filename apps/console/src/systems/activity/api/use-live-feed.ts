"use client";
import { useEffect, useMemo, useReducer, useRef } from "react";
import { parseActivityEvent } from "@wolfpack/protocol";
import { useTopic } from "../../../shared/events";
import { formatFeed, type FeedLine } from "../../../shared/activity-feed/feed";
import { initialFeed, reduceFeed, type FeedState } from "../model/feed-state";
import { createPresenceSource, type PresenceSource } from "../../../shared/activity-feed/presence-source";
import type { PresenceSnapshot } from "../service";

/**
 * The live Activity feed (AC-01): `pack.activity` frames through the shared hub (the hub counts its subscribers, so this and the graph overlay
 * share one activity stream), seeded from the presence snapshot on mount and again after a resync.
 */
export interface LiveActivity {
  lines: FeedLine[];
  memory: FeedState["memory"];
  pool: FeedState["pool"];
}

/** The live feed plus what the Memory tab folds: the memory pipeline events and each wolf pool reading. One subscription, one presence seed. */
export function useLiveActivity(loadPresence: () => Promise<PresenceSnapshot>, opts: { privateView?: boolean } = {}): LiveActivity {
  const [state, dispatch] = useReducer(reduceFeed, initialFeed);
  const source = useRef<PresenceSource | null>(null);

  useTopic(
    "pack.activity",
    (e) => {
      const r = parseActivityEvent((e as { event?: unknown }).event);
      if (r.ok) dispatch({ type: "event", event: r.event, now: Date.now() });
    },
    () => {
      dispatch({ type: "resync" });
      source.current?.refresh();
    },
  );

  useEffect(() => {
    const s = createPresenceSource({ load: loadPresence, onSnapshot: (snapshot) => dispatch({ type: "seed", snapshot, now: Date.now() }) });
    source.current = s;
    s.start();
    return () => {
      s.stop();
      source.current = null;
    };
  }, [loadPresence]);

  const lines = useMemo(() => formatFeed(state.events, { private: opts.privateView }), [state.events, opts.privateView]);
  return useMemo(() => ({ lines, memory: state.memory, pool: state.pool }), [lines, state.memory, state.pool]);
}

export function useLiveFeed(loadPresence: () => Promise<PresenceSnapshot>, opts: { privateView?: boolean } = {}): FeedLine[] {
  return useLiveActivity(loadPresence, opts).lines;
}
