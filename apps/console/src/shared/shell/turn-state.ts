// Instant turn state on the sidebar rows. A thread page tells the window at once when its turn starts or ends (the `wolfpack:turn-state`
// event), so the row shows "Working…" before the hub's list catches up; the list is read again when the turn settles.
import type { AnyThreadSummary } from "@wolfpack/protocol";

export const TURN_STATE_EVENT = "wolfpack:turn-state";
export type TurnStateDetail = { id: string; running: boolean };

/** The list with one thread's status flipped to busy (turn started) or idle (turn over). A thread that needs the owner stays as it is on settle. */
export function withTurnState(list: readonly AnyThreadSummary[], id: string, running: boolean): AnyThreadSummary[] {
  return list.map((t) => {
    if (t.id !== id) return t;
    if (running) return { ...t, status: "busy" };
    return t.status === "busy" ? { ...t, status: "idle" } : t;
  });
}
