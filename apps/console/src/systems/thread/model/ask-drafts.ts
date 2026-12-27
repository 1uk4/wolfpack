// Questionnaire text fields (free-text answers, "Other" boxes, the note) keep a draft in the composer-draft store until the ask is submitted.
// One key per thread + ask call + field, so a reload, a thread switch or a minimised bar never loses typed text.
import type { Drafts } from "./drafts";

/** The note box's field id in a draft key (a question id never equals it: ids are short random strings). */
export const ASK_NOTE_FIELD = "note";

export function askDraftKey(threadId: string, callId: string, fieldId: string): string {
  return `ask:${threadId}:${callId}:${fieldId}`;
}

/** The saved text per field (only the non-empty ones) of one ask, for the given question ids and the note. */
export async function loadAskDrafts(drafts: Drafts, threadId: string, callId: string, fieldIds: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const id of [...fieldIds, ASK_NOTE_FIELD]) {
    const t = await drafts.load(askDraftKey(threadId, callId, id));
    if (t !== "") out[id] = t;
  }
  return out;
}

/** Drops every draft of one ask (after a successful submit) and writes at once. */
export async function clearAskDrafts(drafts: Drafts, threadId: string, callId: string, fieldIds: readonly string[]): Promise<void> {
  for (const id of [...fieldIds, ASK_NOTE_FIELD]) drafts.set(askDraftKey(threadId, callId, id), "");
  await drafts.flush();
}
