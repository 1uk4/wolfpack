/**
 * Memory switched off for the provider key (work-wolfpack-HCuz3CM): the sidecar check, the once-per-switch-off notice
 * and the plain "skipped" outcomes consolidation and promote return instead of failing.
 */
import { isUseOn, providersByCapability, offMessage } from "@wolfpack/client/runtime";
import { keyUsesFileFor, readKeyUses } from "@wolfpack/client/node";
import type { ConsolidationResult } from "@wolfpack/wolfd/memory";
import type { PromoteOutcome } from "./memory-actions.js";

export const OFF_CONSOLIDATION: ConsolidationResult = { observationsProcessed: 0, topicsCreated: 0, topicsMerged: 0, topicsSkipped: 0, claimsSubmitted: 0 };

export function skippedPromote(off: string): PromoteOutcome {
  return {
    consolidated: 0,
    promoted: {
      sessionId: "durable",
      topicsProcessed: 0,
      topicsMerged: 0,
      topicsCreated: 0,
      topicsSkipped: 0,
      claimsSubmitted: 0,
      topicsHeld: 0,
      trivialSkipped: 0,
      details: [],
    },
    skipped: `skipped: ${off}`,
  };
}

export function createMemoryOff(getEnv: () => Record<string, string | undefined>, notify: (message: string) => void) {
  let noticed = false;
  /** The named refusal when memory is off for the provider key, else undefined. The sidecar is read per run, so a change applies live. */
  function off(): string | undefined {
    const env = getEnv();
    const keys = env.WOLFPACK_LOCAL_KEYS_FILE?.trim();
    const file = env.WOLFPACK_KEY_USES_FILE?.trim() || (keys ? keyUsesFileFor(keys) : undefined);
    if (!file) return undefined;
    const uses = readKeyUses(file);
    const offProviders = providersByCapability("memory").filter((p) => !isUseOn(uses, p.id, "memory"));
    if (offProviders.length === 0) {
      noticed = false;
      return undefined;
    }
    return offMessage(offProviders[0]!.id, "memory");
  }
  /** `off()` plus the visible notice, once per switch-off; no retry is scheduled. */
  function refuse(): string | undefined {
    const message = off();
    if (message && !noticed) {
      noticed = true;
      notify(message);
    }
    return message;
  }
  return { off, refuse };
}
