// The New loop wizard's pure step gating.
import type { LoopSettings } from "./loop-editor";
import { validateSettings } from "./loop-editor";

export type WizardStep = "describe" | "draft" | "review";
export const WIZARD_STEPS: { id: WizardStep; label: string }[] = [
  { id: "describe", label: "Describe" },
  { id: "draft", label: "Draft" },
  { id: "review", label: "Review" },
];

export interface WizardFields {
  domain: string;
  wolf: string;
  description: string;
  title: string;
  prompt: string;
  settings: LoopSettings;
}

/** Whether Next is enabled on `step`. */
export function canAdvance(step: WizardStep, f: WizardFields): boolean {
  if (step === "describe") return !!f.domain && !!f.wolf && f.description.trim() !== "";
  if (step === "draft") return f.title.trim() !== "" && f.prompt.trim() !== "" && validateSettings(f.settings).valid;
  return false;
}

/** The inputs a draft was made from. */
export type DraftSource = Pick<WizardFields, "domain" | "wolf" | "description">;

/** Whether Next on Describe must ask the wolf again: no draft yet, or the inputs changed since it was made. */
export function needsRedraft(f: DraftSource, drafted: DraftSource | null): boolean {
  return !drafted || drafted.domain !== f.domain || drafted.wolf !== f.wolf || drafted.description !== f.description;
}

/** The steps after the item exists, in order. */
export type CreateStep = "prompt" | "cap" | "enable";
/** Plain words for a step, for "Created X, but <label> failed: ...". */
export const CREATE_STEP_LABEL: Record<CreateStep, string> = { prompt: "saving the prompt", cap: "saving the time cap", enable: "turning the loop on" };
