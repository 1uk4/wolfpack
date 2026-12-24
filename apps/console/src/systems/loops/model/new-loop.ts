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
