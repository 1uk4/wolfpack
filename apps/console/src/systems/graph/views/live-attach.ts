import { parseActivityEvent } from "@wolfpack/protocol";
import type { EventHub } from "../../../shared/events";
import type { PackThread, PackWolf } from "../api/adapter";
import type { PositionMap } from "../model/graph-persistence";
import { LiveOverlay, liveSettingsOf, type Pt } from "./canvas/live-overlay";

/** What the overlay needs of the renderer (the real GraphCanvasRenderer fits). */
export interface OverlayHost {
	setOverlay(o: LiveOverlay | null): void;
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
	/** The overlay saves a dropped wolf's place through this. */
	persist: (positions: PositionMap) => void;
}

export interface LiveAttachment {
	/** New settings (intensity, fade, motion, privacy); the overlay stays attached. */
	configure(settings: unknown, privateView: boolean): void;
	/** A fresh roster after the graph is refetched. */
	roster(wolves: readonly PackWolf[], threads: readonly PackThread[]): void;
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
	const roster = (wolves: readonly PackWolf[], threads: readonly PackThread[]) => {
		const now = Date.now();
		overlay.dispatch({ type: "roster", wolves: wolves.map((w) => w.name), now });
		overlay.dispatch({ type: "threads", threads: threads.map((t) => ({ wolf: t.wolf, id: t.id, title: t.label })), now });
	};
	renderer.setOverlay(overlay);
	renderer.setSavedWolves(homeAndFeature(input.stored));
	overlay.start();
	roster(input.wolves, input.threads);
	const unsubscribe = hub.subscribe(
		"pack.activity",
		(e) => {
			const r = parseActivityEvent((e as { event?: unknown }).event);
			if (r.ok) overlay.dispatch({ type: "event", event: r.event, now: Date.now() });
		},
		{ onResync: () => overlay.dispatch({ type: "resync", now: Date.now() }) },
	);
	return {
		configure(settings, privateView) {
			overlay.configure(liveSettingsOf(settings));
			overlay.setPrivate(privateView);
		},
		roster,
		stop() {
			unsubscribe();
			renderer.setOverlay(null);
			overlay.stop();
		},
	};
}
