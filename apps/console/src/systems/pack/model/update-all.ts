// "Update everything": which machines get an `update.run` and how many updates are pending. Pure; the views feed it the hub's updates rows.
export interface PendingRow { machine: string | null; name: string; available: string | null; commands: readonly string[]; state: string | null }

/** Components with a newer version waiting. */
export const pendingCount = (rows: readonly { available: string | null }[]): number => rows.filter((r) => r.available !== null).length;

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

export type RunState = "queued" | "running" | "done" | "failed";
/** Progress of one machine in an Update everything run, from the sent command and the machine's rows after it. */
export function runState(sent: "pending" | "sent" | "error", rows: readonly { available: string | null; state: string | null }[]): RunState {
	if (sent === "error" || rows.some((r) => r.state === "failed")) return "failed";
	if (sent === "pending") return "queued";
	if (rows.some((r) => r.state === "installing")) return "running";
	return rows.some((r) => r.available !== null) ? "running" : "done";
}
