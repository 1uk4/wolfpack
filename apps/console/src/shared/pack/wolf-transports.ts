// How each wolf on a machine reaches its model, joined from the v1 presence answer (wolfd entries carry `transport`, the hub entry `memoryTransport`). Pure.
export interface PresenceLike {
  machines: {
    id: string;
    machine: string | null;
    entries: { kind: string; id: string; transport?: "api" | "subscription"; memoryTransport?: "subscription" | "api" | "none" }[];
  }[];
  hub: { machine: string; entry: { memoryTransport?: "subscription" | "api" | "none" } };
}
export interface MachineTransports {
  wolves?: { name: string; transport: "api" | "subscription" }[];
  hubMemory?: "subscription" | "api" | "none";
}

/** Wolves of one machine with their reported transport, and the hub's memory transport on the hub machine. If any wolf did not report one (older workerd), the wolf list is left out: unknown is never treated as subscription. */
export function transportsOf(machine: string, presence: PresenceLike | null | undefined): MachineTransports {
  if (!presence) return {};
  const hosts = presence.machines.filter((x) => x.id === machine || x.machine === machine);
  const wolfds = hosts.flatMap((h) => h.entries).filter((e) => e.kind === "wolfd");
  const wolves = wolfds.length > 0 && wolfds.every((e) => e.transport) ? wolfds.map((e) => ({ name: e.id, transport: e.transport! })) : undefined;
  return {
    ...(wolves ? { wolves } : {}),
    ...(presence.hub.machine === machine && presence.hub.entry.memoryTransport ? { hubMemory: presence.hub.entry.memoryTransport } : {}),
  };
}
