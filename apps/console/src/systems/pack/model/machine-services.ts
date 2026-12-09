// The service rows of one machine card: workerd, one wolfd row per wolf, the console, and the hub on the hub machine.
// Pure. Versions come from the hub's update rows first, then from what the machine reported; unknown stays null (shown as a muted dash).
export type ServiceTone = "ok" | "bad" | "warn" | "unknown";
export interface ServiceRow { key: string; label: string; wolf?: string; version: string | null; next: string | null; /** The update row this row's Update button names. */ component: string | null; tone: ServiceTone; installing: boolean }
interface Upd { name: string; current: string | null; available: string | null; state: string | null }
export interface ServiceInput {
	online: boolean;
	isHub: boolean;
	workerd: string | null;
	/** The machine's background-service health status, when the pack health has one. */
	bg: string | null;
	hub: { status: string; version?: string | null } | null;
	wolves: { name: string; state: string }[];
	updates: Upd[];
}
const healthy = (s: string): ServiceTone => (s === "ok" ? "ok" : s === "degraded" ? "warn" : "bad");

export function serviceRows(i: ServiceInput): ServiceRow[] {
	const used = new Set<string>();
	const find = (...names: string[]): Upd | undefined => {
		const u = i.updates.find((x) => names.includes(x.name));
		if (u) used.add(u.name);
		return u;
	};
	const row = (key: string, label: string, u: Upd | undefined, known: string | null, tone: ServiceTone, extra: Partial<ServiceRow> = {}): ServiceRow => ({
		key, label, version: u?.current ?? known, next: u?.available ?? null, component: u && u.available !== null ? u.name : null,
		tone: u?.state === "failed" ? "bad" : u?.state === "installing" ? "warn" : tone, installing: u?.state === "installing", ...extra,
	});
	const rows: ServiceRow[] = [];
	if (i.isHub) rows.push(row("hub", "hub", find("hubd", "hub"), i.hub?.version ?? null, i.hub ? healthy(i.hub.status) : "unknown"));
	rows.push(row("workerd", "workerd", find("workerd"), i.workerd, i.bg ? healthy(i.bg) : i.online ? "unknown" : "unknown"));
	const wolfd = find("wolfd");
	i.wolves.forEach((w, n) => rows.push(row(`wolf-${w.name}`, "wolfd", wolfd, null, w.state === "online" ? "ok" : "bad", { wolf: w.name, ...(n > 0 ? { next: null, component: null } : {}) })));
	rows.push(row("console", "console", find("console"), null, "unknown"));
	for (const u of i.updates) if (!used.has(u.name)) rows.push(row(`u-${u.name}`, u.name, u, null, "unknown"));
	return rows;
}
