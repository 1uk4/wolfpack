"use client";
import type { ComponentType, ReactNode } from "react";
import { ChecklistCard } from "./checklist-card";
import { DecisionCard } from "./decision-card";
import { PlanGraphCard } from "./plan-graph-card";
import type { ObjectCardProps } from "./object-frame";

/** Object-card kinds drawn in the transcript, keyed by object type. Separate from CardRegistry (the ask slice's). A slice adds one line. */
export const objectCards: Record<string, ComponentType<ObjectCardProps>> = {
  decision: DecisionCard,
  checklist: ChecklistCard,
  graph: PlanGraphCard,
};

/** The card for an object part, or null when its type has none (view objects are drawn by ViewCard). */
export function ObjectCard({ objectId, objectType, rev, data }: { objectId: string; objectType: string; rev: number; data: unknown }): ReactNode {
  const Card = objectCards[objectType];
  return Card ? <Card objectId={objectId} rev={rev} data={data} /> : null;
}
