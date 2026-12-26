// Unsaved skill text, kept while the page lives: leaving the editor (back, sidebar, another wolf) must not lose it. A reload does.
import type { SkillFields } from "./skill-text";

/** What the boxes hold: the two fields, or the whole text when the frontmatter cannot be mapped. */
export type SkillDraft = SkillFields & { raw: string | null };

interface Stored {
  draft: SkillDraft;
  /** The copy the edit started from; null for a new skill. */
  base: { id: string; text: string; version: string | number; readOnly?: boolean } | null;
  /** A new skill's name box. */
  name: string;
  /** Versions this editor's own saves replaced. */
  replaced: readonly (string | number)[];
}

const drafts = new Map<string, Stored>();
/** `id` null: the one new skill of a scope. */
export const skillDraftKey = (scope: string, id: string | null): string => JSON.stringify([scope, id]);
export const getSkillDraft = (key: string): Stored | undefined => drafts.get(key);
export const setSkillDraft = (key: string, value: Stored): void => void drafts.set(key, value);
export const dropSkillDraft = (key: string): void => void drafts.delete(key);
export const clearSkillDrafts = (): void => drafts.clear();
