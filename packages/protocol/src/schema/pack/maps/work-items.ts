import type { SystemMap } from "../system-map.js";

/** Work-item memory: the log, the Record, compaction, ship distill and the final tidy. */
export const WORK_ITEMS_MAP: SystemMap = {
  id: "work-items",
  title: "Work items",
  summary: "While a task is bound, log lines are appended; the Record is rewritten from the log; long logs are compacted; at ship the log is distilled and tidied. Each step is a model call on the engine step named.",
  triggers: [
    { id: "t-work", kind: "event", label: "Work happens on a bound item", description: "the log is written in batches", codeRef: "packages/memory/src/consolidation/orchestrator.ts:50", row: 0 },
    { id: "t-long", kind: "event", label: "The log grows too long", description: "size cap", codeRef: "packages/memory/src/work/compact.ts:174", row: 1 },
    { id: "t-ship", kind: "event", label: "The item ships", description: "task done", codeRef: "packages/memory/src/work/ship-distill.ts:74", row: 2 },
  ],
  actors: [{ id: "wolf", kind: "wolf", label: "Wolf or sub-agent bound to an item" }],
  modelCalls: [
    { id: "log", label: "Write log lines", step: "workLog", tier: "fast", promptIds: ["pipeline.work-log"], codeRef: "packages/memory/src/work-log/work-log.ts:96" },
    { id: "record", label: "Rewrite the Record", step: "workRecord", tier: "smart", promptIds: ["pipeline.work-record"], codeRef: "packages/memory/src/work-log/work-record.ts:747" },
    { id: "compact", label: "Compact the log", step: "workCompact", tier: "fast", promptIds: ["pipeline.work-compact"], codeRef: "packages/memory/src/work/compact.ts:174" },
    { id: "ship-distill", label: "Distill at ship", step: "workDistill", tier: "smart", promptIds: ["pipeline.work-distill"], codeRef: "packages/memory/src/work/ship-distill.ts:74" },
    { id: "tidy", label: "Final tidy", step: "workTidy", tier: "smart", promptIds: ["pipeline.work-tidy"], codeRef: "packages/memory/src/work/record-tidy.ts:71" },
    { id: "summary", label: "Task summary", step: "consolidate", tier: "smart", promptIds: ["pipeline.task-summary"], codeRef: "packages/memory/src/work-log/work-memory.ts:176" },
  ],
  codeSteps: [
    { id: "flush", label: "Decide when to flush the log", codeRef: "packages/memory/src/consolidation/orchestrator.ts:50" },
    { id: "pipeline.active-work-header", label: "Bound-item context shown to the wolf", codeRef: "packages/memory/src/config/prompts/tasks.ts" },
  ],
  stores: [{ id: "work-record", kind: "work-record", label: "Work item record", codeRef: "packages/memory/src/work-log/work-record.ts:98" }],
  edges: [
    { from: "t-work", to: "wolf", label: "triggers", crosses: "log events" },
    { from: "wolf", to: "flush", label: "sends", crosses: "pending log lines" },
    { from: "flush", to: "log", label: "sends", crosses: "batch of events" },
    { from: "log", to: "work-record", label: "writes", crosses: "log lines" },
    { from: "work-record", to: "record", label: "reads", crosses: "log and Record" },
    { from: "record", to: "work-record", label: "writes", crosses: "rewritten Record" },
    { from: "t-long", to: "compact", label: "triggers", crosses: "log too long" },
    { from: "work-record", to: "compact", label: "reads", crosses: "the log" },
    { from: "t-ship", to: "ship-distill", label: "triggers", crosses: "item shipped" },
    { from: "work-record", to: "ship-distill", label: "reads", crosses: "log at ship" },
    { from: "ship-distill", to: "tidy", label: "then", crosses: "distilled lines" },
    { from: "tidy", to: "summary", label: "then", crosses: "tidied record" },
    { from: "pipeline.active-work-header", to: "wolf", label: "returns", crosses: "bound item text" },
  ],
  verifiedAgainst: "05ed98d4a",
};
