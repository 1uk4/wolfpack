// "Update everything": which machines get an `update.run` and how many updates are pending. Pure; the views feed it the hub's updates rows.
export interface PendingRow {
  machine: string | null;
  name: string;
  available: string | null;
  commands: readonly string[];
  state: string | null;
}

/** Machines that get one `update.run`: online, something pending that they can run, and nothing already installing. */
export function updateTargets(machines: readonly { id: string; link: string }[], rows: readonly PendingRow[]): string[] {
  return machines
    .filter((m) => m.link === "online")
    .filter((m) => {
      const own = rows.filter((r) => r.machine === m.id);
      return !own.some((r) => r.state === "installing") && own.some((r) => r.available !== null && r.commands.includes("update.run"));
    })
    .map((m) => m.id);
}

/** Pending updates on the machines Update everything acts on, so the badge and the button label agree. */
export const pendingCount = (machines: readonly { id: string; link: string }[], rows: readonly PendingRow[]): number => {
  const ids = new Set(updateTargets(machines, rows));
  return rows.filter((r) => r.machine !== null && ids.has(r.machine) && r.available !== null).length;
};

/** A sent update still showing as running after this long is marked failed. */
export const UPDATE_RUN_TIMEOUT_MS = 10 * 60 * 1000;

export type RunState = "queued" | "running" | "done" | "failed";
/** Progress of one machine in an Update everything run, from the sent command and the machine's rows after it. */
export function runState(sent: "pending" | "sent" | "error", rows: readonly { available: string | null; state: string | null }[], ageMs = 0): RunState {
  if (sent === "error" || rows.some((r) => r.state === "failed")) return "failed";
  if (sent === "pending") return "queued";
  const busy = rows.some((r) => r.state === "installing" || r.available !== null);
  if (!busy) return "done";
  return ageMs > UPDATE_RUN_TIMEOUT_MS ? "failed" : "running";
}

/** The Update everything label: "Up to date" when nothing is pending (muted, not clickable), else the count. */
export const updateAllLabel = (n: number): { label: string; clickable: boolean } =>
  n > 0 ? { label: `Update everything (${n})`, clickable: true } : { label: "Up to date", clickable: false };
