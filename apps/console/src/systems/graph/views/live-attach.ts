import { parseActivityEvent, type PresenceSnapshot } from "@wolfpack/protocol";
import { effectiveWolfColor } from "../model/wolf-color";
import { createPresenceSource } from "../../../shared/activity-feed/presence-source";
import type { EventHub } from "../../../shared/events";
import type { PackThread, PackWolf } from "../api";
import type { PositionMap } from "../model/graph-persistence";
import { LiveOverlay, liveSettingsOf, type Pt } from "./canvas/live-overlay";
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
	/** The overlay saves a dropped wolf's place through this. */
	persist: (positions: PositionMap) => void;
	/** A mouse click on a wolf's body: talk to it (true when handled). */
	onTalk?: (wolf: string) => boolean;
}

export interface LiveAttachment {
	/** New settings (intensity, fade, motion, privacy); the overlay stays attached. */
	configure(settings: unknown, privateView: boolean): void;
	/** A fresh roster after the graph is refetched. */
	roster(wolves: readonly PackWolf[], threads: readonly PackThread[]): void;
	/** The map node the camera flies to for a thread (its feature, else its bound task, else the wolf's domain); null when none is on the map. */
	threadNode(ref: { wolf: string; threadId: string }, has: (nodeId: string) => boolean): string | null;
	/** Detach, stop its clock and drop the pack.activity subscription, so the hub stops asking for activity frames. */
	stop(): void;
}

const homeAndFeature = (p: PositionMap): Map<string, Pt> =>
	new Map(Object.entries(p).filter(([id]) => id.startsWith("home:") || id.startsWith("feature:")).map(([id, pt]) => [id, { x: pt.x, y: pt.y }] as const));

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
	const roster = (wolves: readonly PackWolf[], threads: readonly PackThread[]) => {
		const now = Date.now();
		// Every wolf gets its stable palette colour (its own wolf.yaml colour is not in the pack graph), so none draws neutral.
		overlay.setWolfColors(new Map(wolves.map((w) => [w.name, effectiveWolfColor({ name: w.name })])));
		overlay.dispatch({ type: "roster", wolves: wolves.map((w) => w.name), now });
		overlay.dispatch({ type: "threads", threads: threads.map((t) => ({ wolf: t.wolf, id: t.id, title: t.label })), now });
	};
	renderer.setOverlay(overlay, {
		onOverlaySelect: (hit, pointerType) => {
			if (pointerType !== "touch" && hit.item.kind === "wolf") input.onTalk?.(hit.item.wolf);
		},
	});
	renderer.setSavedWolves(homeAndFeature(input.stored));
	overlay.start();
	roster(input.wolves, input.threads);
	source?.start();
	const unsubscribe = hub.subscribe(
		"pack.activity",
		(e) => {
			const r = parseActivityEvent((e as { event?: unknown }).event);
			if (r.ok) overlay.dispatch({ type: "event", event: r.event, now: Date.now() });
		},
		{ onResync: () => { overlay.dispatch({ type: "resync", now: Date.now() }); source?.refresh(); } },
	);
	return {
		configure(settings, privateView) {
			overlay.configure(liveSettingsOf(settings));
			overlay.setPrivate(privateView);
		},
		roster,
		threadNode: (ref, has) => overlay.threadFocusId(ref, has),
		stop() {
			source?.stop();
			unsubscribe();
			renderer.setOverlay(null);
			overlay.stop();
		},
	};
}
