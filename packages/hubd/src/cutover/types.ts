/** The cutover step interface. One step per file under steps/, registered with one line in steps/index.ts. */

export interface CutoverContext {
  /** The hub data dir being migrated (read; steps write here only in run()). */
  hubData: string;
  /** Where the snapshot, manifest, state file and checklist live. */
  backupDir: string;
  log: (line: string) => void;
  /** Optional: the old console's data dir (holds graph/positions.json); only the carryover step reads it. */
  oldConsoleData?: string;
  /** Optional inputs from CLI flags; every step must work without them. */
  options?: CutoverOptions;
}

export interface CutoverOptions {
  packId?: string;
  packName?: string;
  owner?: string;
  /** YAML file whose top-level `models:` block (or the whole file) becomes pack.yaml models. */
  modelsFrom?: string;
  /** Legacy work source for work-import: the domains dir and the ledger file. */
  workFromDomains?: string;
  workFromLedger?: string;
  workDomains?: string[];
  /** Owner chose to skip work-import when no legacy source is found. */
  skipWorkImport?: boolean;
  /** kb-backfill inputs; the step runs only when both are given. */
  kbReceipts?: string;
  kbInbox?: string;
  kbLibrarianLedger?: string;
}

export interface StepCheck {
  /** "done": the change is already on disk, apply reports it skipped. "pending": run() is needed. */
  state: "done" | "pending";
  detail?: string;
}

export interface CutoverStep {
  /** Stable name: used in the state file and in `done`/`skipped` output. */
  name: string;
  /** Inspect the disk only. Must write nothing. Must be true again after run() (idempotent). */
  check(ctx: CutoverContext): StepCheck | Promise<StepCheck>;
  /** Lines describing what run() would do. Writes nothing. A step that is not built returns ["not implemented"]. */
  plan(ctx: CutoverContext): string[] | Promise<string[]>;
  /** Do the work. Append or create only: never delete. Throw to stop apply. */
  run(ctx: CutoverContext): void | Promise<void>;
}
