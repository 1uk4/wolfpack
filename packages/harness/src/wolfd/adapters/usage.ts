/** The `@wolfpack/usage`-backed UsagePort; `usage()` is the module-level seam, as `hub()` is. */
import { convThreadsFile, createConvThreadMap, createStampRegistry, createUsageIngester, defaultLedgerDir, machineId, mirroredHosts, parseUsageEvent, priceOverrideFromEnv } from "@wolfpack/usage";
import type { UsagePort } from "../ports/usage.js";

export const usageAdapter: UsagePort = {
  createIngester: createUsageIngester,
  priceOverrideFromEnv,
  mirroredHosts,
  createStampRegistry,
  createConvThreadMap,
  convThreadsFile,
  machineId,
  parseEvent: parseUsageEvent,
  defaultLedgerDir,
};

let bound: UsagePort | undefined;
export function usage(): UsagePort { return bound ?? usageAdapter; }
export function bindUsage(port: UsagePort): void { bound = port; }
export function resetUsage(): void { bound = undefined; }
