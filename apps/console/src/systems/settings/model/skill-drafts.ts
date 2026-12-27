// Unsaved skill text and the requests still on their way, kept while the page lives: leaving the editor (back, sidebar, another wolf) must not
// lose them. A reload does, and so does an unpair or another pairing: the text belongs to the hub it was read from.
import { onCacheDrop } from "../../../shared/query/cache-drop";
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

export type SkillResult = { ok: true; data: string | number } | { ok: false; error: { status?: number; code?: string; message?: string } };

/** A save or delete. It stays here until it succeeded, or until an editor has shown why it did not. */
export interface SkillSend {
  what: "save" | "delete";
  skill: string;
  /** The save makes a new skill (also: a deleted one again). */
  create: boolean;
  /** What a save sends. */
  text: string;
  draft: SkillDraft;
  result: Promise<SkillResult>;
}

const sends = new Map<string, SkillSend>();
export const getSkillSend = (key: string): SkillSend | undefined => sends.get(key);
export const dropSkillSend = (key: string): void => void sends.delete(key);
export function addSkillSend(key: string, send: SkillSend): void {
  sends.set(key, send);
  void send.result.then((r) => {
    // Not ours any more: the drafts were cleared, or a later request took the place.
    if (!r.ok || sends.get(key) !== send) return;
    sends.delete(key);
    // Forget only the text that was sent.
    const kept = drafts.get(key)?.draft;
    if (
      send.what === "delete" ||
      (kept &&
        kept.description === send.draft.description &&
        kept.body === send.draft.body &&
        kept.typedOnly === send.draft.typedOnly &&
        kept.raw === send.draft.raw)
    )
      drafts.delete(key);
  });
}

export function clearSkillDrafts(): void {
  drafts.clear();
  sends.clear();
}
onCacheDrop(clearSkillDrafts);
