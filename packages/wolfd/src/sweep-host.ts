/**
 * The librarian's sweep host: the runner lives in @wolfpack/kb-curate; this adapter feeds it the wolf's
 * MemoryEvent bus (looked up on each emit, so a bus disposed and recreated is still reached).
 */
import { startLibrarianSweep as startSweep, type LibrarianSweepOptions as CurateOptions } from "@wolfpack/kb-curate/sweep-runner/sweep-host";
import type { SweepManager } from "@wolfpack/kb-curate/sweep-runner/sweep-worker";
import { memoryEventsFor } from "./memory/events.js";

export { parseInterval, startSweepTimer } from "@wolfpack/kb-curate/sweep-runner/sweep-host";

export interface LibrarianSweepOptions extends Omit<CurateOptions, "emit"> {
  /** The wolf and its den: the sweep's MemoryEvents go on this den's bus. Unset: no events. */
  events?: { den: string; wolf: string };
}

export function startLibrarianSweep(opts: LibrarianSweepOptions): SweepManager {
  const { events, ...rest } = opts;
  return startSweep({ ...rest, ...(events ? { emit: (draft) => memoryEventsFor(events.den, events.wolf).emit(draft) } : {}) });
}
