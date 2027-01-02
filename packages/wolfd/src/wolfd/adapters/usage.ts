/** The `@wolfpack/usage`-backed UsagePort; `usage()` is the module-level seam, as `hub()` is. */
import {
  appendUsageEvent,
  convThreadsFile,
  createConvThreadMap,
  createStampRegistry,
  createUsageIngester,
  defaultLedgerDir,
  eventFromMessage,
  machineId,
  mirroredHosts,
  parseUsageEvent,
  priceOverrideFromEnv,
  summarizeWolfDays,
} from "@wolfpack/usage";
import type { UsagePort } from "../ports/usage.js";

const usageAdapter: UsagePort = {
  createIngester: createUsageIngester,
  priceOverrideFromEnv,
  mirroredHosts,
  createStampRegistry,
  createConvThreadMap,
  convThreadsFile,
  machineId,
  summarizeWolf: summarizeWolfDays,
  parseEvent: parseUsageEvent,
  defaultLedgerDir,
  eventFromMessage,
  appendEvent: appendUsageEvent,
};

export function usage(): UsagePort {
  return usageAdapter;
}
