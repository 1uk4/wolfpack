/**
 * Live state for the machine and wolf routes: the ONLY place those routes learn whether something is connected. Two functions, so
 * presence (F5-5) can replace the body on its TTL store without touching a route handler.
 *
 * Today both read the worker link: a machine is `online` while its link is up, `offline` otherwise; a wolf is as live as its machine.
 * `unknown` is for a wolf the pack has not placed on any machine.
 */
export type Liveness = "online" | "offline" | "unknown";

export interface LiveState {
  machineLink(machine: string): Liveness;
  wolfState(machine: string | undefined, wolf: string): Liveness;
}

export function createLiveState(link: { presence(hostId: string): string }): LiveState {
  const machineLink = (machine: string): Liveness => (link.presence(machine) === "online" ? "online" : "offline");
  return {
    machineLink,
    wolfState: (machine) => (machine === undefined ? "unknown" : machineLink(machine)),
  };
}
