/**
 * Done and complete checks on stored stages. The console reads items that may still
 * carry the legacy `archived` stage, so every call passes LEGACY_STAGE_PHASES.
 */
import { LEGACY_STAGE_PHASES, isComplete, isDone } from "@wolfpack/work";

/** The stage's phase is done (shipped, live). */
export const isDoneStage = (stage: string): boolean => isDone(stage, LEGACY_STAGE_PHASES);

/** The stage needs no more work: done or closed (shipped, live, cancelled, legacy archived). */
export const isCompleteStage = (stage: string): boolean => isComplete(stage, LEGACY_STAGE_PHASES);
