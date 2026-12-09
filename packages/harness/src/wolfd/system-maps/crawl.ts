import type { SystemMap } from "@wolfpack/protocol";

export const CRAWL_MAP: SystemMap = {
  id: "crawl",
  title: "Crawl",
  summary: "Deterministic corpus ingestion: source files are observed, consolidated into topics, then a journey pass links them.",
  trigger: { kind: "owner-action", description: "The owner starts a crawl", codeRef: "packages/memory/src/crawl/run.ts:194" },
  actors: [{ id: "owner", kind: "owner", label: "Owner" }],
  modelCalls: [
    { id: "crawl-observe", label: "Observe a source file", step: "classify", tier: "fast", promptIds: ["pipeline.crawl-observer", "pipeline.crawl-observer-user"], codeRef: "packages/memory/src/observer/observe.ts:50" },
    { id: "crawl-consolidate", label: "Consolidate observations into topics", step: "consolidate", tier: "smart", promptIds: ["pipeline.crawl-consolidate", "pipeline.crawl-consolidate-user"], codeRef: "packages/memory/src/crawl/consolidate.ts:304" },
    { id: "crawl-journey", label: "Journey pass", step: "consolidate", tier: "smart", promptIds: ["pipeline.crawl-journey", "pipeline.crawl-journey-user"], codeRef: "packages/memory/src/crawl/journey.ts:102" },
  ],
  codeSteps: [{ id: "run", label: "Plan and run with a concurrency limit", codeRef: "packages/memory/src/crawl/run.ts:166" }],
  stores: [{ id: "den", kind: "den", label: "Crawl topics", codeRef: "packages/memory/src/crawl/run.ts:342" }],
  edges: [
    { from: "owner", to: "run", label: "triggers", crosses: "source path" },
    { from: "run", to: "crawl-observe", label: "sends", crosses: "source files" },
    { from: "crawl-observe", to: "crawl-consolidate", label: "sends", crosses: "observations" },
    { from: "crawl-consolidate", to: "den", label: "writes", crosses: "topics" },
    { from: "den", to: "crawl-journey", label: "reads", crosses: "topics" },
  ],
  verifiedAgainst: "05ed98d4a",
};
