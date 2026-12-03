/**
 * Ledger types — the observation buffer.
 * Extracted from OM, stripped of Pi-specific types.
 */

/**
 * A stored observation with computed token count.
 * The timestamp doubles as the unique ID.
 */
export interface Observation {
  timestamp: string;
  content: string;
  tokenCount: number;
  domain?: string;
  /** Work item (task) that was bound when this was observed. Tagged
   *  observations feed that item's Record, not the den. */
  work?: string;
  /** The bound task's parent feature, when it had one. */
  feature?: string;
  /** Set instead of work/feature on a general observation (memory.generalToDen): it goes to the den, and this keeps the bound ids for tracing. Nothing routes on it. */
  origin?: { work?: string; feature?: string };
  /** The focus stamped on the source message when it was written (F9c). Missing = unfocused: the observation files to the inbox. Not part of the observation id. */
  focus?: { workspace: string; itemId?: string; featureId?: string };
}

/**
 * Ledger event: observations recorded by an observer.
 */
export interface ObservationsRecorded {
  type: "observations_recorded";
  observations: Observation[];
  /** The chunk watermark — observations cover content up to this ID */
  coversUpToId: string;
}

/**
 * Ledger event: observations tombstoned after consolidation.
 */
export interface ObservationsDropped {
  type: "observations_dropped";
  observationTimestamps: string[];
  coversUpToId: string;
}

/**
 * Ledger event: cost record from a worker run.
 */
export interface CostRecord {
  type: "cost";
  costUsd: number;
  role: "observer" | "consolidator";
  runId: string;
}

export type LedgerEvent =
  | ObservationsRecorded
  | ObservationsDropped
  | CostRecord;
