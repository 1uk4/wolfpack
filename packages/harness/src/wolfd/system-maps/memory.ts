import type { SystemMap } from "@wolfpack/protocol";

/** Observe, pool, consolidate, distill, hub inbox. Verified against the code on the commit below. */
export const MEMORY_MAP: SystemMap = {
  id: "memory",
  title: "Memory",
  summary:
    "Each turn is observed into a pool; consolidation folds the pool into den topics; distill turns a topic into a KB contribution sent to the hub inbox, where the curator picks it up. Code defaults: trigger hybrid, 20000 tokens or 4h (DEFAULT_CONSOLIDATION); a wolf.yaml memory.consolidation block overrides them.",
  trigger: { kind: "schedule", description: "Consolidation: code default is trigger hybrid, 20000 tokens or 4h. Note: this wolf's wolf.yaml (memory.consolidation, lines 13-16) sets threshold 40000 and interval 12h", codeRef: "packages/engine/src/wolfconfig/schema.ts:67" },
  actors: [
    { id: "wolf", kind: "wolf", label: "Wolf thread", codeRef: "packages/memory/src/observer/observe.ts:33" },
    { id: "hubd", kind: "hubd", label: "Hub curator", codeRef: "packages/hubd/src/curator.ts:336" },
  ],
  modelCalls: [
    { id: "observe", label: "Observe a turn", step: "classify", tier: "fast", promptIds: ["pipeline.observer", "pipeline.observer-user"], codeRef: "packages/memory/src/observer/observe.ts:50" },
    { id: "consolidate", label: "Consolidate pool into den topics", step: "consolidate", tier: "smart", promptIds: ["memory.consolidate-system", "memory.consolidate-user", "memory.consolidate-legacy-user", "pipeline.pack-digest"], codeRef: "packages/harness/src/memory/consolidation.ts:86" },
    { id: "distill", label: "Distill a topic into a KB contribution", step: "distill", tier: "smart", promptIds: ["pipeline.distill", "pipeline.distill-graduation", "pipeline.distill-graduation-standing"], codeRef: "packages/memory/src/distill.ts:231" },
  ],
  codeSteps: [
    { id: "pool-stats", label: "Check pool size against the trigger", codeRef: "packages/harness/src/memory/consolidation.ts:246" },
    { id: "promote-pass", label: "Session promote pass", codeRef: "packages/harness/src/memory/promote-run.ts:52" },
  ],
  stores: [
    { id: "pool", kind: "pool", label: "Observation pool", codeRef: "packages/harness/src/memory/consolidation.ts:228" },
    { id: "den", kind: "den", label: "Den topics", codeRef: "packages/harness/src/memory/consolidation.ts:127" },
    { id: "inbox", kind: "hub-inbox", label: "Hub inbox", codeRef: "packages/hubd/src/contributions.ts:126" },
  ],
  edges: [
    { from: "wolf", to: "observe", label: "sends", crosses: "the finished turn" },
    { from: "observe", to: "pool", label: "writes", crosses: "observations" },
    { from: "pool", to: "pool-stats", label: "reads", crosses: "count and tokens" },
    { from: "pool-stats", to: "consolidate", label: "triggers", crosses: "threshold or interval reached" },
    { from: "pool", to: "consolidate", label: "reads", crosses: "pooled observations" },
    { from: "consolidate", to: "den", label: "writes", crosses: "topic files" },
    { from: "den", to: "promote-pass", label: "reads", crosses: "topics ready to promote" },
    { from: "promote-pass", to: "distill", label: "sends", crosses: "one topic" },
    { from: "distill", to: "inbox", label: "writes", crosses: "KB contribution" },
    { from: "inbox", to: "hubd", label: "reads", crosses: "contributions to place" },
  ],
  verifiedAgainst: "05ed98d4a",
};
