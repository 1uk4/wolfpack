"use client";
import { useEffect, useMemo, useReducer, useRef } from "react";
import { parseActivityEvent } from "@wolfpack/protocol";
import type { BrowserClient } from "@wolfpack/client/browser";
import { useTopic } from "../../../shared/events";
import { formatFeed, type FeedLine } from "../../../shared/activity-feed/feed";
import { initialFeed, reduceFeed } from "../model/feed-state";
import { createPresenceSource, type PresenceSource } from "../../../shared/activity-feed/presence-source";

/**
 * The live Activity feed (AC-01): `pack.activity` frames through the shared hub (the hub counts its subscribers, so this and the graph overlay
 * share one activity stream), seeded from the presence snapshot on mount and again after a resync.
 */
export function useLiveFeed(client: Pick<BrowserClient, "api">, opts: { privateView?: boolean } = {}): FeedLine[] {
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
		const s = createPresenceSource({ load: () => client.api.activity.presence(), onSnapshot: (snapshot) => dispatch({ type: "seed", snapshot, now: Date.now() }) });
		source.current = s;
		s.start();
		return () => {
			s.stop();
			source.current = null;
		};
	}, [client]);

	return useMemo(() => formatFeed(state.events, { private: opts.privateView }), [state.events, opts.privateView]);
}
