import type { LocalWorkServerHandle } from "@wolfpack/engine";

/** The shared work server workerd owns for a sandbox root (the hubd `work-server` child process); one shape with wolfd's, from engine's spawnWorkServer. */
export type { LocalWorkServerHandle };

/** Starts the work server on `ledgerDir`; the server takes the ledger writer lock itself. */
export type StartWorkServer = (opts: { ledgerDir: string }) => Promise<LocalWorkServerHandle>;

export interface SharedWorkServer {
  url: string;
  close(): Promise<void>;
}
