/** File stat for the KB activity ledger's cache key (work-wolfpack-Xh0dUUm). Sync, as the read path is. */
import { statSync } from "node:fs";

export interface LedgerStatPort {
  /** mtime (ms) and size of the file, or `undefined` when it cannot be stat'ed. */
  stat(file: string): { mtimeMs: number; size: number } | undefined;
}

export function createLedgerStatPort(): LedgerStatPort {
  return {
    stat(file) {
      try {
        const s = statSync(file);
        return { mtimeMs: s.mtimeMs, size: s.size };
      } catch {
        return undefined;
      }
    },
  };
}
