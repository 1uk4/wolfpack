import type { SystemMap } from "../system-map.js";

/** Observe, pool, consolidate, distill, hub inbox. Verified against the code on the commit below. */
export const MEMORY_MAP: SystemMap = {
  id: "memory",
  title: "Memory",
  summary:
    "Each turn is observed into a pool; consolidation folds the pool into den topics; distill turns a topic into a KB contribution sent to the hub inbox, where the curator picks it up. By default it runs every 4 hours or after 20k tokens, whichever comes first; each wolf can change this in wolf.yaml.",
  triggers: [
    { id: "t-turn", kind: "event", label: "A turn ends", description: "any thread", codeRef: "packages/memory/src/observer/observe.ts:33", row: 0 },
    {
      id: "t-consolidate",
      kind: "schedule",
      label: "Every 4h or 20k tokens",
      description: "Every 4 hours or 20k tokens, whichever comes first (you can change this per wolf)",
      codeRef: "packages/engine/src/config/wolfconfig/schema.ts:67",
      row: 1,
    },
    {
      id: "t-promote",
      kind: "event",
      label: "Topic ready to promote",
      description: "changed, not in the KB",
      codeRef: "packages/memory/src/consolidation/promote-run.ts:52",
      row: 2,
    },
    { id: "t-poll", kind: "schedule", label: "Every 60 s", description: "hub poll", codeRef: "packages/hubd/src/services/curator/curator.ts:70", row: 3 },
  ],
  actors: [
    { id: "wolf", kind: "wolf", label: "wolfd memory extension", codeRef: "packages/memory/src/observer/observe.ts:33", row: 0 },
    { id: "hubd", kind: "hubd", label: "Hub curator", codeRef: "packages/hubd/src/services/curator/curator.ts:337", row: 3 },
  ],
  modelCalls: [
    {
      id: "observe",
      label: "Observe a turn",
      step: "classify",
      tier: "fast",
      promptIds: ["pipeline.observer", "pipeline.observer-user"],
      row: 0,
      codeRef: "packages/memory/src/observer/observe.ts:50",
    },
    {
      id: "consolidate",
      label: "Consolidate pool into den topics",
      step: "consolidate",
      tier: "smart",
      promptIds: ["memory.consolidate-system", "memory.consolidate-user", "pipeline.pack-digest"],
      row: 1,
      codeRef: "packages/memory/src/consolidation/consolidation.ts:101",
    },
    {
      id: "distill",
      label: "Distill a topic into a KB contribution",
      step: "distill",
      tier: "smart",
      promptIds: ["pipeline.distill", "pipeline.clarity-block", "pipeline.distill-graduation", "pipeline.distill-graduation-standing"],
      row: 2,
      codeRef: "packages/memory/src/den/distill.ts:231",
    },
  ],
  codeSteps: [
    { id: "pool-stats", label: "wolfd consolidation: check the pool against the trigger", row: 1, codeRef: "packages/memory/src/consolidation/pool.ts:54" },
    { id: "promote-pass", label: "wolfd promote pass", row: 2, codeRef: "packages/memory/src/consolidation/promote-run.ts:52" },
  ],
  stores: [
    { id: "pool", kind: "pool", label: "Observation pool", row: 0, codeRef: "packages/memory/src/consolidation/pool.ts:36" },
    { id: "den", kind: "den", label: "Den topics", row: 1, codeRef: "packages/memory/src/consolidation/consolidation.ts:256" },
    { id: "inbox", kind: "hub-inbox", label: "Hub inbox", row: 2, codeRef: "packages/hubd/src/services/contributions/contributions.ts:126" },
    { id: "kb", kind: "kb", label: "Knowledge base", row: 3, codeRef: "packages/kb-curate/src/librarian/sweep/sweep.ts:69" },
  ],
  edges: [
    { from: "t-turn", to: "wolf", label: "triggers", crosses: "the finished turn" },
    { from: "wolf", to: "observe", label: "sends", crosses: "the finished turn" },
    { from: "observe", to: "pool", label: "returns", crosses: "observations as JSON" },
    { from: "t-consolidate", to: "pool-stats", label: "triggers", crosses: "threshold or interval reached" },
    { from: "pool-stats", to: "consolidate", label: "sends", crosses: "count and tokens" },
    { from: "pool", to: "consolidate", label: "reads", crosses: "pooled observations" },
    { from: "consolidate", to: "den", label: "returns", crosses: "topic actions as JSON" },
    { from: "t-promote", to: "promote-pass", label: "triggers", crosses: "a topic changed" },
    { from: "den", to: "promote-pass", label: "reads", crosses: "topics ready to promote" },
    { from: "promote-pass", to: "distill", label: "sends", crosses: "one topic" },
    { from: "distill", to: "inbox", label: "returns", crosses: "KB contribution as JSON" },
    { from: "t-poll", to: "hubd", label: "triggers", crosses: "poll tick" },
    { from: "inbox", to: "hubd", label: "reads", crosses: "contributions to place" },
    { from: "hubd", to: "kb", label: "writes", crosses: "curated entries (see the KB curator map)" },
  ],
  verifiedAgainst: "05ed98d4a",
};
