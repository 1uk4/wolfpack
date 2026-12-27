// Pure helpers for reading a prompt: the token estimate and the order of its parts. Shared by the prompt reader and the settings maps page.
import type { PromptView } from "@wolfpack/protocol";

/** ≈ tokens: characters / 4, rounded up. Always shown with a leading ≈. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const PART_ORDER = ["role", "task", "inputs", "rules", "examples", "output", "body"] as const;
/** Existing parts in reading order. */
export function orderParts(parts: PromptView["parts"]): NonNullable<PromptView["parts"]> {
  return [...(parts ?? [])].sort((a, b) => PART_ORDER.indexOf(a.kind) - PART_ORDER.indexOf(b.kind) || a.start - b.start);
}
