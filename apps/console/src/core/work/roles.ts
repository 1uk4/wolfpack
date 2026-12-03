/**
 * Roles and phases for the console's work logic (pure, browser-safe). Code reads a kind's role and a stage's phase from the
 * workspace shape, never their names. The console reads the default shape until the hub serves each workspace's own (F7);
 * the legacy `archived` stage is closed-phase until F6-11 turns it into a flag.
 */
import { DEFAULT_WORKSPACE_SHAPE, LEGACY_STAGE_PHASES, phaseOfStage, roleOfKind, type Phase, type Role } from "@wolfpack/work";

const SHAPE = DEFAULT_WORKSPACE_SHAPE;

export const roleOf = (kind: string): Role | undefined => roleOfKind(SHAPE, kind);
export const isContainerKind = (kind: string): boolean => roleOf(kind) === "container";
export const isDeliverableKind = (kind: string): boolean => roleOf(kind) === "deliverable";
export const isUnitKind = (kind: string): boolean => roleOf(kind) === "unit";

/** The stage's phase, including the legacy archived stage. */
export const phaseOf = (stage: string): Phase | undefined => LEGACY_STAGE_PHASES[stage] ?? phaseOfStage(SHAPE, stage);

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
