/**
 * Label thresholds, PER METHOD. ALL UNCALIBRATED first guesses (no labelled corpus has been run through them yet). The two scales differ:
 * an embedding score is a cosine similarity (related prose is routinely 0.5+, so "update" starts higher), the text score is a token-overlap
 * measure that is near 0 for unrelated text. Calibrate each against real release reviews before trusting a label unreviewed.
 * duplicate = best score >= duplicateScore AND body similarity (shingle Jaccard) >= duplicateBody; update = best score >= update; else new.
 */
export interface Thresholds {
  duplicateScore: number;
  duplicateBody: number;
  update: number;
}
export const EMBEDDING_THRESHOLDS: Thresholds = { duplicateScore: 0.9, duplicateBody: 0.85, update: 0.6 }; // uncalibrated
export const TEXT_THRESHOLDS: Thresholds = { duplicateScore: 0.9, duplicateBody: 0.85, update: 0.4 }; // uncalibrated
/** Kept for callers/tests that name the duplicate body bar (same value for both methods today). */
export const DUPLICATE_BODY_SIMILARITY = EMBEDDING_THRESHOLDS.duplicateBody;

export const tokens = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/** 3-word shingles of the normalised (lowercased, punctuation-free) text; texts under 3 words use single words. */
export function shingles(text: string): Set<string> {
  const t = tokens(text);
  const n = t.length >= 3 ? 3 : 1;
  const s = new Set<string>();
  for (let i = 0; i + n <= t.length; i++) s.add(t.slice(i, i + n).join(" "));
  return s;
}
export function jaccard<T>(A: Set<T>, B: Set<T>): number {
  if (A.size === 0 && B.size === 0) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
/** Jaccard overlap of the shingle sets. 1 = identical, 0 = disjoint. */
export function bodySimilarity(a: string, b: string): number {
  return jaccard(shingles(a), shingles(b));
}

export type MatchLabel = "new" | "update" | "duplicate";

/** The label rule: maps the best match's score and body similarity to new / update / duplicate (hubd's private `label`). */
export function matchLabel(best: { score: number; bodySimilarity: number } | undefined, t: Thresholds): MatchLabel {
  if (!best) return "new";
  if (best.score >= t.duplicateScore && best.bodySimilarity >= t.duplicateBody) return "duplicate";
  return best.score >= t.update ? "update" : "new";
}
