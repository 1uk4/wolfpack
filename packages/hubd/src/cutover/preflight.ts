import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Pending machine-outbox files under a workerd data dir: the queue itself and the held conflicts (never flushed here). */
export function pendingOutbox(workerdData: string): string[] {
  const out: string[] = [];
  for (const sub of ["outbox", join("outbox", "conflicts")]) {
    const dir = join(workerdData, sub);
    if (existsSync(dir)) for (const n of readdirSync(dir)) if (n.endsWith(".json")) out.push(join(sub, n));
  }
  return out;
}

/** Throws when a visible machine outbox still holds entries; returns the checklist text for machines this host cannot see. */
export function outboxPreflight(workerdData: string[]): { refusals: string[]; checklist: string } {
  const refusals = workerdData.flatMap((d) => {
    const p = pendingOutbox(d);
    return p.length ? [`${d}: ${p.length} pending outbox entr${p.length === 1 ? "y" : "ies"}; let workerd drain it, then retry`] : [];
  });
  const checklist =
    "- Machines other than this host: drain each machine's outbox before the import (this tool never flushes remotely).\n" +
    "  On each machine: stop its wolves, wait until `<workerd data>/outbox` has no `.json` files and `outbox/conflicts` is empty, or pass its data dir to `--workerd-data` when it is visible here.\n";
  return { refusals, checklist };
}
