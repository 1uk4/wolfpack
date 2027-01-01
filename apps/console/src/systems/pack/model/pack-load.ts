// The sidebar Pack panel's rows (work-wolfpack-5wm3L66): each machine with its load and heat, and its wolves with their share of the
// machine's RAM and their last-24 h tokens, from GET /v1/presence. Pure; the view draws what this returns.
import type { UpdateState } from "@wolfpack/client/runtime";
import type { PresenceView } from "../../../shared/sdk";
import { heatOf, type Heat } from "../../../shared/pack/load-heat";

const worst = (...hs: Heat[]): Heat => (hs.includes("hot") ? "hot" : hs.includes("warm") ? "warm" : "ok");

export interface LoadWolf {
  name: string;
  online: boolean;
  /** Resident memory of the wolf's process tree, MB. */
  rssMb?: number;
  /** rssMb as a share of the machine's RAM, 0-100 (the memory bar). */
  memShare?: number;
  cpuPct?: number;
  /** input + output tokens over the last 24 h. */
  tokens?: number;
  usd?: number;
}

export interface LoadMachine {
  id: string;
  name: string;
  /** The machine name as presence reports it (no display fallback); `presence.load` events carry this, not `id`. */
  machine?: string;
  online: boolean;
  /** True when the hub runs on this machine (presence names the hub's machine by id or name). */
  hostsHub?: boolean;
  /** When workerd made this report (ms); the same value means the same report. */
  at?: number;
  cpuPct?: number;
  memPct?: number;
  memTotalMb?: number;
  diskPct?: number;
  /** The meter's figure: the higher of CPU and RAM. */
  loadPct?: number;
  /** CPU and RAM heat. */
  heat: Heat;
  /** Disk shows only when it is warm or hot (owner, 23 Dec). */
  diskHeat: Heat;
  wolves: LoadWolf[];
  updateState?: UpdateState;
}

/** One row per reporting machine (online first, then by name), each with the wolves its last report listed (by name). */
export function packLoad(p: PresenceView): LoadMachine[] {
  return p.machines
    .flatMap((m): LoadMachine[] => {
      const host = m.entries.find((e) => e.kind === "workerd");
      if (!host) return [];
      const load = host.load;
      const online = m.link === "online";
      const wolves = p.wolves
        .filter((w) => w.machine === m.id)
        .map((w): LoadWolf => {
          const e = m.entries.find((x) => x.kind === "wolfd" && x.id === w.name);
          const up = online && w.state === "online";
          const share = up && e?.rssMb !== undefined && load?.memTotalMb ? Math.min(100, (e.rssMb / load.memTotalMb) * 100) : undefined;
          const t = e?.tokens24h;
          return {
            name: w.name,
            online: up,
            ...(up && e?.rssMb !== undefined ? { rssMb: e.rssMb } : {}),
            ...(share !== undefined ? { memShare: share } : {}),
            ...(up && e?.cpuPct !== undefined ? { cpuPct: e.cpuPct } : {}),
            ...(t ? { tokens: t.input + t.output, ...(t.usd !== undefined ? { usd: t.usd } : {}) } : {}),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      const live = online ? load : undefined;
      const loadPct = live ? Math.max(live.cpuPct, live.memPct) : undefined;
      return [
        {
          id: m.id,
          name: m.machine ?? m.id,
          ...(typeof m.machine === "string" ? { machine: m.machine } : {}),
          online,
          ...(m.id === p.hub.machine || m.machine === p.hub.machine ? { hostsHub: true } : {}),
          at: m.at,
          ...(live
            ? {
                cpuPct: live.cpuPct,
                memPct: live.memPct,
                memTotalMb: live.memTotalMb,
                loadPct,
                ...(live.diskPct !== undefined ? { diskPct: live.diskPct } : {}),
              }
            : {}),
          heat: worst(heatOf(live?.cpuPct), heatOf(live?.memPct)),
          diskHeat: heatOf(live?.diskPct),
          wolves,
          ...(host.updateState ? { updateState: host.updateState as UpdateState } : {}),
        },
      ];
    })
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
}

/** 420 -> "420 MB", 1536 -> "1.5 GB". */
export function compactMb(mb: number): string {
  return mb < 1024 ? `${Math.round(mb)}M` : `${(mb / 1024).toFixed(1)}G`;
}

/** The largest 24 h token count among all wolves in the panel: the full width of every token bar. 0 when none reported. */
export function maxTokens(machines: LoadMachine[]): number {
  return Math.max(0, ...machines.flatMap((m) => m.wolves.map((w) => w.tokens ?? 0)));
}
