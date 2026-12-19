/** Existence and readability probes for `hubd work-orphans` (work-wolfpack-Xh0dUUm). Sync: an offline command. */
import { accessSync, constants, existsSync, statSync } from "node:fs";

export interface WorkDirProbePort {
  exists(path: string): boolean;
  /** True when the path is a directory the process can list and enter (R and X); false on any error. */
  isReadableDir(dir: string): boolean;
}

export function createWorkDirProbePort(): WorkDirProbePort {
  return {
    exists: (path) => existsSync(path),
    isReadableDir(dir) {
      try {
        if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
        accessSync(dir, constants.R_OK | constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
  };
}
