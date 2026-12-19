import type { SystemMap } from "../system-map.js";

/** The hub sweep. Its prompts live on the hub (hubd GET /v1/settings, ids `sweep.*`), not in the wolf catalog; promptIds name them and the console reads them read-only from the hub. */
export const KB_CURATOR_MAP: SystemMap = {
  id: "kb-curator",
  title: "KB curator (hub)",
  summary: "The hub sweep places each inbox contribution in the section tree: embed, place, match and confirm the subject, produce the entry. Two flows: filing (each contribution) and tidying (a changed section is summarised, labelled and, if too large, split). Prompts are hub-side and not in the wolf catalog.",
  triggers: [
    { id: "t-poll", kind: "schedule", label: "Every 60 s", description: "hub poll (default)", codeRef: "packages/hubd/src/services/curator/curator.ts:70" },
    { id: "t-section", kind: "event", label: "A section changes", description: "after an entry is written", codeRef: "packages/hubd/src/services/curator/curator.ts:337" },
  ],
  actors: [{ id: "hubd", kind: "hubd", label: "Hub curator", codeRef: "packages/hubd/src/services/curator/curator.ts:337" }],
  modelCalls: [
    { id: "section-pick", label: "Pick a section (fallback)", step: "classifyToSection", tier: "fast", promptSource: "hub", promptIds: ["sweep.section-pick"], codeRef: "packages/kb-curate/src/librarian/produce/oracles.ts:39" },
    { id: "match-subject", label: "Match subject", step: "matchSubject", tier: "fast", promptSource: "hub", promptIds: ["sweep.match-subject"], codeRef: "packages/kb-curate/src/librarian/produce/oracles.ts:77" },
    { id: "confirm-subject", label: "Confirm subject", step: "confirmSubject", tier: "fast", promptSource: "hub", promptIds: ["sweep.confirm-subject"], codeRef: "packages/kb-curate/src/librarian/produce/oracles.ts:114" },
    { id: "produce", label: "Produce the entry", step: "produce", tier: "smart", promptSource: "hub", promptIds: ["sweep.produce"], codeRef: "packages/kb-curate/src/librarian/produce/produce.ts:231" },
    { id: "summarise", label: "Summarise a section", step: "sectionSummary", tier: "fast", promptSource: "hub", promptIds: ["sweep.section-summary"], codeRef: "packages/kb-curate/src/librarian/sweep/summarize.ts:46" },
    { id: "label", label: "Label a section", step: "labelSection", tier: "fast", promptSource: "hub", promptIds: ["sweep.label-section"], codeRef: "packages/kb-curate/src/librarian/sweep/summarize.ts:81" },
    { id: "split", label: "Split a section", step: "splitSection", tier: "fast", promptSource: "hub", promptIds: ["sweep.split-section"], codeRef: "packages/kb-curate/src/librarian/sweep/summarize.ts:111" },
  ],
  codeSteps: [
    { id: "embed", label: "Embed the contribution", codeRef: "packages/kb-curate/src/librarian/sweep/sweep.ts:303" },
    { id: "place", label: "Place in the section tree", codeRef: "packages/kb-curate/src/librarian/tree/section-tree.ts:57" },
  ],
  stores: [
    { id: "inbox", kind: "hub-inbox", label: "Hub inbox", codeRef: "packages/hubd/src/services/contributions/contributions.ts:126" },
    { id: "kb", kind: "kb", label: "Knowledge base", codeRef: "packages/kb-curate/src/librarian/sweep/sweep.ts:69" },
  ],
  edges: [
    { from: "t-poll", to: "hubd", label: "triggers", crosses: "poll tick" },
    { from: "hubd", to: "inbox", label: "reads", crosses: "pending contributions" },
    { from: "hubd", to: "embed", label: "sends", crosses: "pending contribution" },
    { from: "embed", to: "place", label: "returns", crosses: "vector" },
    { from: "place", to: "section-pick", label: "triggers", crosses: "the contribution", when: "no confident section" },
    { from: "section-pick", to: "match-subject", label: "then", crosses: "chosen section" },
    { from: "place", to: "match-subject", label: "sends", crosses: "candidate entries" },
    { from: "match-subject", to: "confirm-subject", label: "then", crosses: "candidate subject", when: "borderline match" },
    { from: "confirm-subject", to: "produce", label: "then", crosses: "subject verdict" },
    { from: "produce", to: "kb", label: "writes", crosses: "entry" },
    { from: "t-section", to: "summarise", label: "triggers", crosses: "section changed" },
    { from: "summarise", to: "label", label: "then", crosses: "section summary" },
    { from: "label", to: "split", label: "then", crosses: "section label", when: "section too large" },
  ],
  verifiedAgainst: "05ed98d4a",
};
