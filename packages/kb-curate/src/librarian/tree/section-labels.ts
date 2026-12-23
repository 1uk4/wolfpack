/**
 * Generic section labels. A top-level section named "Delivered" or "Index" says nothing about its members, and a cluster summary
 * that is only a status word makes one (work-wolfpack-YFm2DWx). The sweep must not open a section from such a label.
 */

const GENERIC = new Set([
  "delivered",
  "index",
  "misc",
  "miscellaneous",
  "other",
  "others",
  "general",
  "done",
  "shipped",
  "archive",
  "archived",
  "completed",
  "todo",
  "notes",
  "uncategorized",
  "uncategorised",
]);

/** True for a label or title that is generic or index-like: one of the denylisted words, alone (case and punctuation ignored). */
export function isGenericSectionLabel(label: string): boolean {
  const words = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return words === "" || GENERIC.has(words);
}

/** True when a den topic key ends in `~split-<N>-<word>` with a generic word (the word is a status tag, not a subject). */
export function hasGenericSplitSuffix(denTopicId: string): boolean {
  const m = /~split-\d+-([^~]*)$/.exec(denTopicId);
  return !!m && isGenericSectionLabel(m[1].replace(/-/g, " "));
}
