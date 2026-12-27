/**
 * Live state for the machine and wolf routes: the ONLY place those routes learn whether something is connected. Both functions read the
 * presence store (presence.ts), so the routes and GET /v1/presence cannot disagree.
 *
 * A machine is `online` while its link is up and its last report is within the TTL; a wolf is `online` only if its machine is and the
 * machine's report says its wolfd answered. `unknown` is for a wolf the pack has not placed on any machine.
 */
export type Liveness = "online" | "offline" | "unknown";

export interface LiveState {
  machineLink(machine: string): Liveness;
  wolfState(machine: string | undefined, wolf: string): Liveness;
}

export function createLiveState(presence: LiveState): LiveState {
  return { machineLink: (m) => presence.machineLink(m), wolfState: (m, w) => presence.wolfState(m, w) };
}
