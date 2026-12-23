import type { SystemMap } from "../system-map.js";

export const CRAWL_MAP: SystemMap = {
  id: "crawl",
  title: "Crawl",
  summary: "Deterministic corpus ingestion: source files are observed, consolidated into topics, then a journey pass links them.",
  triggers: [
    { id: "t-crawl", kind: "owner-action", label: "The owner starts a crawl", description: "source path", codeRef: "packages/memory/src/crawl/run.ts:194" },
  ],
  actors: [{ id: "owner", kind: "owner", label: "Owner" }],
  modelCalls: [
    {
      id: "crawl-observe",
      label: "Observe a source file",
      step: "classify",
      tier: "fast",
      promptIds: ["pipeline.crawl-observer", "pipeline.crawl-observer-user"],
      codeRef: "packages/memory/src/observer/observe.ts:50",
    },
    {
      id: "crawl-consolidate",
      label: "Consolidate observations into topics",
      step: "consolidate",
      tier: "smart",
      promptIds: ["pipeline.crawl-consolidate", "pipeline.crawl-consolidate-user"],
      codeRef: "packages/memory/src/crawl/consolidate.ts:304",
    },
    {
      id: "crawl-journey",
      label: "Journey pass",
      step: "consolidate",
      tier: "smart",
      promptIds: ["pipeline.crawl-journey", "pipeline.crawl-journey-user"],
      codeRef: "packages/memory/src/crawl/journey.ts:102",
    },
  ],
  codeSteps: [{ id: "run", label: "Plan and run with a concurrency limit", codeRef: "packages/memory/src/crawl/run.ts:166" }],
  stores: [{ id: "den", kind: "den", label: "Crawl topics", codeRef: "packages/memory/src/crawl/run.ts:342" }],
  edges: [
    { from: "t-crawl", to: "owner", label: "triggers", crosses: "crawl request" },
    { from: "owner", to: "run", label: "sends", crosses: "source path" },
    { from: "run", to: "crawl-observe", label: "sends", crosses: "source files" },
    { from: "crawl-observe", to: "crawl-consolidate", label: "then", crosses: "observations" },
    { from: "crawl-consolidate", to: "den", label: "writes", crosses: "topics" },
    { from: "den", to: "crawl-journey", label: "reads", crosses: "topics" },
  ],
  verifiedAgainst: "05ed98d4a",
};
