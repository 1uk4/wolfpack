/** Graph render settings, stored in the hub pref `console.render-settings` (one key shared with the other render choices; unknown keys are kept by the writer). */
export interface GraphSettings {
	/** Draw the work-item dependency arrows. Default on; settings saved before the toggle read as on. */
	depArrows: boolean;
	/** Show the live overlay (wolves and their trips). Default on. */
	live: boolean;
}

export const DEFAULT_GRAPH_SETTINGS: GraphSettings = { depArrows: true, live: true };

export function sanitizeGraphSettings(raw: unknown): GraphSettings {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	return { depArrows: r.depArrows !== false, live: r.live !== false };
}
