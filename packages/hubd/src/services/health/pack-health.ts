// Grades a presence snapshot for GET /v1/pack/health. Pure and in memory: no probes. Lives here because only the hub serves it.
import type { PackHealth, PresenceResponse } from "@wolfpack/protocol";

/** An event-loop lag p99 at or above this many ms grades a link "degraded" (slow). */
const PACK_HEALTH_SLOW_LAG_MS = 250;

const RANK = { ok: 0, degraded: 1, down: 2 } as const;
type Grade = keyof typeof RANK;
/** Grades a presence snapshot. Pure. An offline link is down, a service with slow lag is degraded; a wolf is down when it is offline or its machine is. */
export function gradePackHealth(p: PresenceResponse, at: number): PackHealth {
  const slow = (l?: number) => l !== undefined && l >= PACK_HEALTH_SLOW_LAG_MS;
  const hubStatus: Grade = slow(p.hub.entry.lagMs) ? "degraded" : "ok";
  const machines = p.machines.map((m) => {
    const status: Grade = m.link === "offline" ? "down" : m.entries.some((e) => slow(e.lagMs)) ? "degraded" : "ok";
    return {
      id: m.id,
      machine: m.machine,
      status,
      ...(status === "down" ? { reason: "offline" as const } : status === "degraded" ? { reason: "slow" as const } : {}),
      ageS: m.ageS,
    };
  });
  const down = new Set(machines.filter((m) => m.status === "down").flatMap((m) => [m.id, ...(m.machine ? [m.machine] : [])]));
  const wolves = p.wolves.map((w) => {
    const machineDown = down.has(w.machine);
    const status: Grade = w.state === "offline" || machineDown ? "down" : "ok";
    return {
      name: w.name,
      machine: w.machine,
      status,
      ...(status === "down" ? { reason: machineDown ? ("machine_offline" as const) : ("offline" as const) } : {}),
    };
  });
  const all: Grade[] = [hubStatus, ...machines.map((m) => m.status), ...wolves.map((w) => w.status)];
  const status = all.reduce<Grade>((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");
  const { version, uptimeS, lagMs } = p.hub.entry;
  return {
    status,
    at,
    hub: { status: hubStatus, ...(version ? { version } : {}), ...(uptimeS !== undefined ? { uptimeS } : {}), ...(lagMs !== undefined ? { lagMs } : {}) },
    machines,
    wolves,
  };
}
