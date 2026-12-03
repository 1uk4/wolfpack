import type { BrowserClient } from "@wolfpack/client/browser";
import type { PackGraph } from "@wolfpack/protocol";
import { PREF_KEYS } from "../../../shared/prefs/keys";
import type { ProgressRow } from "../model/progress";
import { sanitizeGraphSettings, type GraphSettings } from "../model/settings";
import { sanitizePositions, type PositionMap } from "../model/positions";

const MAX_WORK_PAGES = 10;

/** One read of the graph (GET /v1/graph) with the work rows the progress rings need (GET /v1/work, summary fields, archived included). */
export async function loadGraph(client: Pick<BrowserClient, "api">): Promise<{ graph: PackGraph; work: ProgressRow[] }> {
	const [graph, work] = await Promise.all([client.api.graph.get(), loadWork(client)]);
	return { graph, work };
}

async function loadWork(client: Pick<BrowserClient, "api">): Promise<ProgressRow[]> {
	const rows: ProgressRow[] = [];
	let cursor: string | undefined;
	for (let i = 0; i < MAX_WORK_PAGES; i++) {
		const page = await client.api.work.list({ query: { fields: "summary", limit: 500, ...(cursor ? { cursor } : {}) } });
		for (const w of page.items) rows.push({ id: w.id, stage: w.stage, partOf: w.partOf ?? null, ...(w.archived ? { archived: true } : {}) });
		if (!page.next) break;
		cursor = page.next;
	}
	return rows;
}

export async function loadPrefs(client: Pick<BrowserClient, "prefs">): Promise<{ settings: GraphSettings; positions: PositionMap; raw: Record<string, unknown> }> {
	const [s, p] = await Promise.all([client.prefs.read(PREF_KEYS.renderSettings), client.prefs.read(PREF_KEYS.graphPositions)]);
	const raw = s.value && typeof s.value === "object" ? (s.value as Record<string, unknown>) : {};
	return { settings: sanitizeGraphSettings(raw), positions: sanitizePositions(p.value), raw };
}

/** Saves the toggle without losing the other render settings stored under the same key. */
export async function saveSettings(client: Pick<BrowserClient, "prefs">, raw: Record<string, unknown>, next: GraphSettings): Promise<void> {
	await client.prefs.write(PREF_KEYS.renderSettings, { ...raw, ...next });
}

export async function savePositions(client: Pick<BrowserClient, "prefs">, positions: PositionMap): Promise<void> {
	await client.prefs.write(PREF_KEYS.graphPositions, positions);
}
