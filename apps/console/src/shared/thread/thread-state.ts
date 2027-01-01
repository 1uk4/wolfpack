export type ThreadLine = { kind: "needs-you" | "failed" | "compacting" | "working" | "errored"; since?: string; quietSince?: string } | null;

interface StateFields {
  status?: string | undefined;
  state?: string | undefined;
  turnStartedAt?: string | undefined;
  compactingSince?: string | undefined;
  erroredAt?: string | undefined;
  quietSince?: string | undefined;
}

const since = (at: string | undefined): { since?: string } => (at ? { since: at } : {});

/** `needsSince`: from the needs-you list. `away`: the wolf is out of reach, so what it was doing is not known. */
export function threadLine(t: StateFields, { needsSince, away = false }: { needsSince?: string | undefined; away?: boolean } = {}): ThreadLine {
  if (needsSince || t.status === "needs-you") return { kind: "needs-you", ...since(needsSince) };
  if (t.state === "failed") return { kind: "failed" };
  if (away) return null;
  if (t.compactingSince) return { kind: "compacting", ...since(t.compactingSince) };
  if (t.status === "busy" || t.state === "running")
    return { kind: "working", ...since(t.turnStartedAt), ...(t.quietSince ? { quietSince: t.quietSince } : {}) };
  return t.erroredAt ? { kind: "errored" } : null;
}

export function durationText(from: string | undefined, now: number): string {
  const min = Math.floor((now - Date.parse(from ?? "")) / 60_000);
  if (!Number.isFinite(min)) return "";
  if (min < 1) return "<1 min";
  if (min < 60) return `${min} min`;
  return min < 1440 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
}

export interface MachineUpdate {
  state: string;
  lastCheck: string | null;
  phase?: string | undefined;
}

export type WolfLink = "online" | "updating" | "offline";

/** An updater report is trusted for a short while only: a machine that died mid-update must not read Updating for ever. */
export function wolfLink(w: { online: boolean; update?: MachineUpdate | undefined }, now: number): WolfLink {
  if (w.online) return "online";
  const u = w.update;
  const ttl = u?.state === "installing" && u.phase !== "waiting-idle" ? 10 * 60_000 : u?.state === "updated" ? 2 * 60_000 : 0;
  return now - Date.parse(u?.lastCheck ?? "") < ttl ? "updating" : "offline";
}
