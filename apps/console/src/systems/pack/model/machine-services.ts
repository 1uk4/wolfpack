// The service rows of one machine card: workerd, one wolfd row per wolf, the console, and the hub on the hub machine.
// Pure. Versions come from the hub's update rows first, then from what the machine reported; unknown stays null (shown as a muted dash).
export type ServiceTone = "ok" | "bad" | "warn" | "unknown";
export interface ServiceRow {
  key: string;
  label: string;
  wolf?: string;
  version: string | null;
  next: string | null;
  /** The update row this row's Update button names. */ component: string | null;
  tone: ServiceTone;
  /** Why the dot has its colour (its tooltip). */ why: string;
  installing: boolean;
}
interface Upd {
  name: string;
  current: string | null;
  available: string | null;
  state: string | null;
  /** The machine the row belongs to; null or absent is the hub's own row. */
  machine?: string | null;
}
export interface ServiceInput {
  online: boolean;
  isHub: boolean;
  workerd: string | null;
  /** Every version the machine reported (`workerd`, `console`, `hubd`, `wolfd/<wolf>`). */
  versions?: Record<string, string>;
  /** The machine's background-service health status, when the pack health has one. */
  bg: string | null;
  /** Why the pack health graded the background service as it did (`offline`, `slow`), when it says. */
  bgReason?: string | null;
  hub: { status: string; version?: string | null } | null;
  wolves: { name: string; state: string }[];
  updates: Upd[];
}
const WHY: Record<ServiceTone, string> = { ok: "Running", warn: "Degraded or updating", bad: "Down or failed", unknown: "No report from this machine" };
const REASON: Record<string, string> = { offline: "Offline: the hub has not heard from this machine", slow: "Slow: its reports are late" };
const healthy = (s: string): ServiceTone => (s === "ok" ? "ok" : s === "degraded" ? "warn" : "bad");

export function serviceRows(i: ServiceInput): ServiceRow[] {
  const used = new Set<string>();
  // On a hub machine the hub's own row (machine null) wins over the machine's own hubd component; both count as used so neither adds a second row.
  const find = (...names: string[]): Upd | undefined => {
    const all = i.updates.filter((x) => names.includes(x.name));
    const u = all.find((x) => x.machine == null) ?? all[0];
    for (const x of all) used.add(x.name);
    return u;
  };
  const row = (key: string, label: string, u: Upd | undefined, known: string | null, tone: ServiceTone, extra: Partial<ServiceRow> = {}): ServiceRow => ({
    key,
    label,
    version: u?.current ?? known ?? null,
    next: u?.available ?? null,
    // Updates are whole-machine for now: only the units the old update path understands carry a button (workerd, and the hub's own hubd row).
    component: u && u.available !== null && (u.name === "workerd" || (u.name === "hubd" && u.machine == null)) ? u.name : null,
    tone: u?.state === "failed" ? "bad" : u?.state === "installing" ? "warn" : tone,
    installing: u?.state === "installing",
    why: "",
    ...extra,
  });
  const rows: ServiceRow[] = [];
  if (i.isHub) rows.push(row("hub", "hub", find("hubd", "hub"), i.hub?.version ?? i.versions?.hubd ?? null, i.hub ? healthy(i.hub.status) : "unknown"));
  rows.push(
    row(
      "workerd",
      "workerd",
      find("workerd"),
      i.workerd ?? i.versions?.workerd ?? null,
      i.bg ? healthy(i.bg) : "unknown",
      i.bgReason && REASON[i.bgReason] ? { why: REASON[i.bgReason]! } : {},
    ),
  );
  const wolfd = find("wolfd");
  const wolfNames = new Set(i.wolves.map((w) => `wolfd/${w.name}`));
  for (const u of i.updates) if (wolfNames.has(u.name)) used.add(u.name); // per-wolf rows feed their wolf's row below; an orphan wolfd/<x> gets its own row at the end
  const anyWolfd = Object.entries(i.versions ?? {}).find(([k]) => k.startsWith("wolfd/"))?.[1] ?? null;
  i.wolves.forEach((w, n) => {
    const own = i.updates.find((x) => x.name === `wolfd/${w.name}`);
    rows.push(
      row(`wolf-${w.name}`, "wolfd", own ?? wolfd, i.versions?.[`wolfd/${w.name}`] ?? anyWolfd, w.state === "online" ? "ok" : "bad", {
        wolf: w.name,
        ...(n > 0 && !own ? { next: null } : {}),
      }),
    );
  });
  // The console is its own service only where something reports it. The hub sends a row per bundled part for every machine: a worker runs no cli or hubd service.
  const consoleUpd = find("console");
  const consoleVersion = i.versions?.console ?? null;
  if (consoleVersion || (i.isHub && consoleUpd)) rows.push(row("console", "console", consoleUpd, consoleVersion, i.online ? "ok" : "unknown"));
  if (!i.isHub) find("cli", "hubd");
  for (const u of i.updates) if (!used.has(u.name)) rows.push(row(`u-${u.name}`, u.name, u, null, "unknown"));
  return rows.map((r) => ({
    ...r,
    why:
      r.why ||
      (r.installing ? "Updating now" : r.tone === "bad" && r.component === null && r.next === null && r.label !== "wolfd" ? "Down or failed" : WHY[r.tone]),
  }));
}
