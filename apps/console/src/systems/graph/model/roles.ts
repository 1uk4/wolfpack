/**
 * Roles and phases for the console's work logic (pure, browser-safe). Code reads a kind's role and a stage's phase from the
 * workspace shape, never their names. The console reads the default shape until the hub serves each workspace's own (F7);
 * archived is an item flag, not a stage (F6-11).
 */
import { DEFAULT_WORKSPACE_SHAPE, phaseOfStage, roleOfKind, type Phase, type Role } from "@wolfpack/work";

const SHAPE = DEFAULT_WORKSPACE_SHAPE;

export const roleOf = (kind: string): Role | undefined => roleOfKind(SHAPE, kind);
export const isContainerKind = (kind: string): boolean => roleOf(kind) === "container";
export const isDeliverableKind = (kind: string): boolean => roleOf(kind) === "deliverable";
export const isUnitKind = (kind: string): boolean => roleOf(kind) === "unit";

/** The first kind name with the role in the default shape (for the rare place that must name one, e.g. a synthetic group row). */
export const kindOfRole = (role: Role): string => SHAPE.kinds.find((k) => k.role === role)?.name ?? "";

/** The stage's phase in the default shape. */
export const phaseOf = (stage: string): Phase | undefined => phaseOfStage(SHAPE, stage);

/** The stage an item without a stage reads as: the last stage of the open phase (planned, scoped, not started). */
export const plannedStage = (): string => [...SHAPE.stages].reverse().find((s) => s.phase === "open")?.name ?? "";

/** Work is under way (active phase). */
export const isActiveStage = (stage: string): boolean => phaseOf(stage) === "active";

const PHASE_RANK: readonly Phase[] = ["active", "done", "ready", "open", "waiting", "closed"];

/**
 * Sort rank for the default sort: active work first, then done, then the pipeline's front (later stages before earlier ones),
 * then waiting and closed. An unknown stage ranks last.
 */
export function stageRank(stage: string): number {
  const phase = phaseOf(stage);
  if (!phase) return 1000;
  const names = SHAPE.stages.map((s) => s.name);
  const index = names.indexOf(stage);
  const within = index === -1 ? names.length : phase === "ready" || phase === "open" ? names.length - index : index;
  return PHASE_RANK.indexOf(phase) * 100 + within;
}
