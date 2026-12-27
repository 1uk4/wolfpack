/**
 * Test stand-ins for `KbPort` (memory's own tests only; not exported from the package).
 *
 *  kbFor      the real KB-backed port over temp-dir roots (what the wolf runtime supplies), for tests that read the inbox back.
 *  memoryKb   an in-memory port: no KB on disk. `nearest` answers canned hits, `submit` records what was sent.
 */
import { createKbPort } from "@wolfpack/kb-read/client";
import type { KbHubTarget } from "@wolfpack/kb-read/client";
import { lintKnowledge, type KbRoots } from "@wolfpack/kb-core";
import type { KbPort, NearestHit, SubmitInput } from "../kb-port/kb-port.js";

const NO_ROOTS: KbRoots = { kbBase: "", opsRoot: "", denLocal: "" };

export const kbFor = (roots: KbRoots = NO_ROOTS, hub?: KbHubTarget): KbPort => createKbPort({ roots, hub });

export interface MemoryKb extends KbPort {
  submitted: SubmitInput[];
}

export function memoryKb(opts: { nearest?: NearestHit[] | (() => Promise<NearestHit[]>) } = {}): MemoryKb {
  const submitted: SubmitInput[] = [];
  return {
    submitted,
    nearest: async () => (typeof opts.nearest === "function" ? opts.nearest() : (opts.nearest ?? [])),
    lint: (input) => lintKnowledge(input),
    receipts: async () => ({ receipts: [], source: "local" }),
    check: async () => ({}),
    submit: (input) => {
      submitted.push(input);
      return { denTopicId: input.denTopicId, contentHash: "0".repeat(12), domainHint: input.domainHint };
    },
  };
}
