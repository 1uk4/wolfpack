"use client";
// The graph's detail card: the facts of one node, one body per node kind (the model is describeNode). Presentational; placement is the pane's job.
import type { ReactNode } from "react";
import { stageLabel, type CardLink, type NodeCard } from "../model/kb-graph-model";

export const KIND_LABEL: Record<NodeCard["kind"], string> = {
  domain: "Domain",
  factory: "Factory",
  section: "Section",
  entry: "Entry",
  work: "Work",
  "den-topic": "Den topic",
};

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right text-foreground">{children}</span>
    </div>
  );
}

export function LinkList({ title, links, onSelectNode }: { title: string; links: readonly CardLink[]; onSelectNode: (id: string) => void }) {
  if (links.length === 0) return null;
  return (
    <div className="mt-3 flex flex-col gap-0.5">
      <div className="text-xs text-muted-foreground">{title}</div>
      {links.map((l) => (
        <button
          key={l.id}
          type="button"
          onClick={() => onSelectNode(l.id)}
          className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-sm text-foreground transition-colors hover:bg-accent md:min-h-0"
        >
          <span className="min-w-0 flex-1 truncate">{l.label}</span>
        </button>
      ))}
    </div>
  );
}

/** The label and value rows of a card (what the card knows without a read). */
export function CardFacts({ card }: { card: NodeCard }) {
  return (
    <div className="flex flex-col gap-1" data-testid="graph-card" data-kind={card.kind}>
      {card.domain && card.kind !== "domain" && <Field label="Domain">{card.domain.label}</Field>}
      {card.section && <Field label="Section">{card.section.label}</Field>}
      {card.entryKind && <Field label="Kind">{card.entryKind}</Field>}
      {card.maturity && <Field label="Maturity">{card.maturity}</Field>}
      {card.stage && <Field label="Stage">{stageLabel(card.stage, card.workKind, card)}</Field>}
      {card.workKind && <Field label="Type">{card.workKind}</Field>}
      {card.assignee && <Field label="Assignee">{card.assignee}</Field>}
      {card.wolf && <Field label="Wolf">{card.wolf}</Field>}
      {card.promotable !== undefined && <Field label="Promotable">{card.promotable ? "yes" : "private"}</Field>}
      {card.updated && <Field label="Updated">{card.updated}</Field>}
      {card.counts &&
        Object.entries(card.counts).map(([kind, n]) => (
          <Field key={kind} label={KIND_LABEL[kind as NodeCard["kind"]] ?? kind}>
            {n}
          </Field>
        ))}
      {card.stageCounts &&
        Object.entries(card.stageCounts).map(([stage, n]) => (
          <Field key={stage} label={stage.replace(/_/g, " ")}>
            {n}
          </Field>
        ))}
    </div>
  );
}
