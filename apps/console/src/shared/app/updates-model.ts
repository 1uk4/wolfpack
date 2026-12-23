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

/** The release the notice is about: the console row's version, else the one version every part moves to, else null. */
export function releaseVersion(rows: readonly UpdateRow[]): string | null {
  const behind = rows.filter((r) => r.available !== null);
  const consoleRow = behind.find((r) => r.name === "console");
  if (consoleRow) return consoleRow.available;
  const versions = new Set(behind.map((r) => r.available));
  return versions.size === 1 ? [...versions][0]! : null;
}

/** One dismissal key per release: the sorted set of target versions. A new release changes it. */
export function releaseKey(rows: readonly UpdateRow[]): string {
  return [...new Set(rows.filter((r) => r.available !== null).map((r) => `${r.name}@${r.available}`))].sort().join(",");
}

/** What "Update all" does: rows it can start now, and rows it skips with the reason shown on that row. */
export function planUpdateAll(rows: readonly UpdateRow[]): { run: UpdateRow[]; skipped: { row: UpdateRow; why: string }[] } {
  const run: UpdateRow[] = [];
  const skipped: { row: UpdateRow; why: string }[] = [];
  for (const row of rows) {
    if (row.available === null || row.state === "failed") continue;
    if (canUpdateNow(row)) run.push(row);
    else skipped.push({ row, why: skipReason(row) });
  }
  return { run, skipped };
}

function skipReason(row: UpdateRow): string {
  if (row.machine === null) return "Updates from Pack > Machines";
  if (!row.online) return "Offline";
  if (!row.commands.includes("update.run")) return "Cannot update remotely";
  return "Already updating";
}

/** True when a fetched build id is present and differs from the loaded one (never on a failed fetch). */
export function buildChanged(loaded: string | null, fetched: string | null): boolean {
  return loaded !== null && fetched !== null && loaded !== fetched;
}
