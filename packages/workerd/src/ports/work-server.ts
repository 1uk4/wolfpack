/** The shared work server workerd owns for a sandbox root (the hubd `work-server` child process). */
export interface LocalWorkServerHandle {
  url: string;
  /** The Bearer token the sandbox's wolves send (WORK_TOKEN). */
  token: string;
  close(): Promise<void>;
}

/** Starts the work server on `ledgerDir`; the server takes the ledger writer lock itself. */
export type StartWorkServer = (opts: { ledgerDir: string }) => Promise<LocalWorkServerHandle>;

export interface SharedWorkServer {
  url: string;
  close(): Promise<void>;
}
