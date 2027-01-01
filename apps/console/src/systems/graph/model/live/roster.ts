import type { RosterThread } from "./live-state";

/** The console's thread roster as the overlay's rows (as the old live layer sent them: every thread, home and chat included): the hub's pack graph lists no threads, so this is where idle feature hubs come from. */
export function rosterThreadsOf(
  byWolf: Readonly<
    Record<string, readonly { id: string; title?: string; kind?: string; closed?: boolean; openerThreadId?: string; state?: string }[] | undefined>
  >,
): RosterThread[] {
  const out: RosterThread[] = [];
  for (const [wolf, rows] of Object.entries(byWolf)) {
    for (const t of rows ?? []) if (t.state !== "failed") out.push({ wolf, id: t.id, title: t.title, closed: t.closed, openerThreadId: t.openerThreadId });
  }
  return out;
}
