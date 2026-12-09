import type { SystemMap } from "@wolfpack/protocol";

/** The hub sweep. Its prompts live on the hub (hubd GET /v1/settings), so promptIds is empty here. */
export const KB_CURATOR_MAP: SystemMap = {
  id: "kb-curator",
  title: "KB curator (hubd)",
  summary: "The hub sweep places each inbox contribution in the section tree: embed, place, match and confirm the subject, check contradictions, produce the entry. A maintenance strip summarises, labels and splits sections. Prompts are hub-side and not in the wolf catalog.",
  trigger: { kind: "schedule", description: "Curator poll, every 60 s by default", codeRef: "packages/hubd/src/curator.ts:68" },
  actors: [{ id: "hubd", kind: "hubd", label: "hubd curator", codeRef: "packages/hubd/src/curator.ts:336" }],
  modelCalls: [
    { id: "section-pick", label: "Pick a section (fallback)", step: "classifyToSection", tier: "fast", promptIds: [], codeRef: "packages/kb/src/librarian/oracles.ts:39" },
    { id: "match-subject", label: "Match subject", step: "matchSubject", tier: "fast", promptIds: [], codeRef: "packages/kb/src/librarian/oracles.ts:77" },
    { id: "confirm-subject", label: "Confirm subject", step: "confirmSubject", tier: "fast", promptIds: [], codeRef: "packages/kb/src/librarian/oracles.ts:114" },
    { id: "contradict", label: "Contradiction check", step: "contradict", tier: "fast", promptIds: [], codeRef: "packages/kb/src/librarian/produce.ts" },
    { id: "produce", label: "Produce the entry", step: "produce", tier: "smart", promptIds: [], codeRef: "packages/kb/src/librarian/produce.ts:231" },
    { id: "summarise", label: "Summarise a section", step: "sectionSummary", tier: "fast", promptIds: [], codeRef: "packages/kb/src/librarian/summarize.ts:46" },
    { id: "label", label: "Label a section", step: "labelSection", tier: "fast", promptIds: [], codeRef: "packages/kb/src/librarian/summarize.ts:81" },
    { id: "split", label: "Split a section", step: "splitSection", tier: "fast", promptIds: [], codeRef: "packages/kb/src/librarian/summarize.ts:111" },
  ],
  codeSteps: [
    { id: "embed", label: "Embed the contribution", codeRef: "packages/kb/src/librarian/embed.ts" },
    { id: "place", label: "Place in the section tree", codeRef: "packages/kb/src/librarian/section-tree.ts" },
  ],
  stores: [
    { id: "inbox", kind: "hub-inbox", label: "Hub inbox", codeRef: "packages/hubd/src/contributions.ts" },
    { id: "kb", kind: "kb", label: "Knowledge base", codeRef: "packages/kb/src/librarian/sweep.ts:334" },
  ],
  edges: [
    { from: "hubd", to: "inbox", label: "reads", crosses: "pending contributions" },
    { from: "inbox", to: "embed", label: "sends", crosses: "contribution text" },
    { from: "embed", to: "place", label: "returns", crosses: "vector" },
    { from: "place", to: "section-pick", label: "triggers", crosses: "no confident section" },
    { from: "place", to: "match-subject", label: "sends", crosses: "candidate entries" },
    { from: "match-subject", to: "confirm-subject", label: "sends", crosses: "borderline match" },
    { from: "confirm-subject", to: "contradict", label: "sends", crosses: "subject verdict" },
    { from: "contradict", to: "produce", label: "sends", crosses: "conflicts found" },
    { from: "produce", to: "kb", label: "writes", crosses: "entry" },
    { from: "kb", to: "summarise", label: "triggers", crosses: "section changed" },
    { from: "summarise", to: "label", label: "sends", crosses: "section summary" },
    { from: "label", to: "split", label: "triggers", crosses: "section too large" },
  ],
  verifiedAgainst: "05ed98d4a",
};
