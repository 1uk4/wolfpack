// Pure state of the update views, shared by the shell banner and the Updates page (decision 0071).
import type { UpdatesView } from "../sdk";

export type UpdateRow = UpdatesView["components"][number];

/** Stages in which the host updater is already working: a second "Update now" would only be refused. */
const WORKING = new Set(["checking", "downloading", "installing"]);

export function behindRows(view: UpdatesView): UpdateRow[] {
	return view.components.filter((r) => r.available !== null);
}

/** Names exactly what is behind (component, machine, version). A new release changes it, so a dismissal holds for one set of versions only. */
export function signature(view: UpdatesView): string {
	return behindRows(view)
		.map((r) => `${r.name}@${r.machine ?? "hub"}:${r.available}`)
		.sort()
		.join(",");
}

/** The banner line, or null when nothing is behind or the owner already dismissed this set of versions. */
export function bannerLine(view: UpdatesView, dismissed: string | null): string | null {
	const behind = behindRows(view);
	if (behind.length === 0 || signature(view) === dismissed) return null;
	return behind.length === 1 ? "An update is available." : `${behind.length} updates are available.`;
}

/** "Update now" is offered only where the machine is online, advertised update.run, and its updater is not already busy. */
export function canUpdateNow(row: UpdateRow): boolean {
	return row.machine !== null && row.online && row.commands.includes("update.run") && !(row.state && WORKING.has(row.state));
}

export function rowTitle(row: UpdateRow): string {
	return row.machine ? `${row.name} on ${row.machine}` : row.name;
}

export const DISMISS_KEY = "wolfpack.updates.dismissed";
