/**
 * The work vocabulary (design: docs/design/restructure/05-kinds-and-stages.md).
 * Imports nothing from other workspace packages.
 */

/** Fixed lifecycle phases. A workspace maps each of its stages to one. */
export const PHASES = ["open", "ready", "active", "waiting", "done", "closed"] as const;
export type Phase = (typeof PHASES)[number];

/** Fixed roles a kind plays in the work tree. */
export const ROLES = ["container", "deliverable", "unit", "note"] as const;
export type Role = (typeof ROLES)[number];

/** Default kinds. */
export const WORK_KINDS = ["idea", "initiative", "feature", "task", "issue", "spike"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

export const DEFAULT_KIND_ROLES: Readonly<Record<WorkKind, Role>> = {
  idea: "note",
  initiative: "container",
  feature: "deliverable",
  task: "unit",
  issue: "unit",
  spike: "unit",
};

/** Default stages, in pipeline order. `archived` is no longer a stage (it becomes a flag). */
export const STAGES = [
  "idea",
  "plan",
  "feasibility",
  "approved",
  "in_build",
  "blocked",
  "shipped",
  "live",
  "cancelled",
] as const;
export type Stage = (typeof STAGES)[number];

export const DEFAULT_STAGE_PHASES: Readonly<Record<Stage, Phase>> = {
  idea: "open",
  plan: "open",
  feasibility: "ready",
  approved: "ready",
  in_build: "active",
  blocked: "waiting",
  shipped: "done",
  live: "done",
  cancelled: "closed",
};

/**
 * Default phases plus the legacy `archived` stage. Stored data still has the
 * archived stage; F6 migrates it to the flag and deletes this map.
 */
export const LEGACY_STAGE_PHASES: Readonly<Record<string, Phase>> = { ...DEFAULT_STAGE_PHASES, archived: "closed" };

/** A workspace's stage → phase map. Stage names are workspace-defined strings. */
export type StagePhases = Readonly<Record<string, Phase>>;

/** True when the stage's phase is `done`. Unknown stage: false. */
export function isDone(stage: string, phaseOf: StagePhases = DEFAULT_STAGE_PHASES): boolean {
  return Object.hasOwn(phaseOf, stage) && phaseOf[stage] === "done";
}

/** True when the item needs no more work: its stage's phase is `done` or `closed` (05 §3). Reads phases, never stage names. */
export function isComplete(stage: string, phaseOf: StagePhases = DEFAULT_STAGE_PHASES): boolean {
  return Object.hasOwn(phaseOf, stage) && (phaseOf[stage] === "done" || phaseOf[stage] === "closed");
}
