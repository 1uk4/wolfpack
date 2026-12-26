/**
 * Done and complete checks on stored stages. Archived is a flag on the item, not a stage, so these read the
 * default shape's phases only.
 */
import { DEFAULT_STAGE_PHASES, isComplete, isDone } from "@wolfpack/work";

/** The stage's phase is done (shipped, live). */
export const isDoneStage = (stage: string): boolean => isDone(stage, DEFAULT_STAGE_PHASES);

/** The stage needs no more work: done or closed (shipped, live, cancelled). */
export const isCompleteStage = (stage: string): boolean => isComplete(stage, DEFAULT_STAGE_PHASES);
