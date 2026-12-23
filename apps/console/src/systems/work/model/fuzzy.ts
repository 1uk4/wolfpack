// Search match for the Work table. Written from the behaviour (not from the old file): a query is split on spaces; every word must appear in some
// field (case-insensitive substring). A word earns more when it equals a field, then when a field starts with it, least when it sits inside one.
// A query that appears whole inside one field earns a bonus. An empty query matches everything with 0; no match is null.

const EXACT = 100;
const PREFIX = 60;
const INSIDE = 20;
const WHOLE_QUERY = 50;

/** Higher is better; `null` when some word of the query is in no field. */
export function fuzzyScore(query: string, ...fields: string[]): number | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const haystack = fields.map((f) => f.toLowerCase());
  let score = 0;
  for (const w of words) {
    let best = -1;
    for (const f of haystack) {
      const at = f.indexOf(w);
      if (at < 0) continue;
      best = Math.max(best, f === w ? EXACT : at === 0 ? PREFIX : INSIDE);
    }
    if (best < 0) return null;
    score += best;
  }
  const whole = words.join(" ");
  if (words.length > 1 && haystack.some((f) => f.replace(/[^a-z0-9.]+/g, " ").includes(whole))) score += WHOLE_QUERY;
  return score;
}
