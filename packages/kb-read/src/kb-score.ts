import type { KbDoc, KbSnapshot } from "./kb-docs.js";
import { shingles, tokens } from "./match.js";

const ratio = (a: number, b: number, inter: number): number => (a === 0 && b === 0 ? 1 : inter / (a + b - inter));

export function bodyScorer(words: KbSnapshot["words"], body: string): (doc: KbDoc) => number {
  const wanted = shingles(body);
  const size = wanted.size;
  const grams = size && wanted.values().next().value!.includes(" ") ? 3 : 1;
  const index = new Map<number, Map<number, Map<number, number>> | number>();
  const at = new Uint8Array(words.size); // bit p: the word is at position p of a wanted shingle
  let k = 0;
  for (const s of wanted) {
    const ids = s.split(" ").map((w) => words.get(w));
    const n = k++;
    if (ids.some((id) => id === undefined)) continue; // a word no entry has: the shingle matches nothing
    const [a, b, c] = ids as number[];
    ids.forEach((id, p) => (at[id!]! |= 1 << p));
    if (grams === 1) {
      index.set(a!, n);
      continue;
    }
    let second = index.get(a!) as Map<number, Map<number, number>> | undefined;
    if (!second) index.set(a!, (second = new Map()));
    let third = second.get(b!);
    if (!third) second.set(b!, (third = new Map()));
    third.set(c!, n);
  }
  const seen = new Int32Array(size);
  let round = 0;
  return (doc) => {
    const w = doc.words;
    let inter = 0;
    round++;
    if ((w.length >= 3 ? 3 : 1) === grams) {
      for (let i = 0; i + grams <= w.length; i++) {
        const a = w[i]!;
        if (!(at[a]! & 1)) continue;
        let n: number | undefined;
        if (grams === 1) n = index.get(a) as number | undefined;
        else {
          const b = w[i + 1]!;
          const c = w[i + 2]!;
          if (!(at[b]! & 2) || !(at[c]! & 4)) continue;
          n = (index.get(a) as Map<number, Map<number, number>>).get(b)?.get(c);
        }
        if (n !== undefined && seen[n] !== round) {
          seen[n] = round;
          inter++;
        }
      }
    }
    return ratio(size, doc.shingleCount, inter);
  };
}

export function titleScorer(words: KbSnapshot["words"], title: string): (doc: KbDoc) => number {
  const wanted = new Set(tokens(title));
  const ids = new Set([...wanted].map((w) => words.get(w)));
  return (doc) => {
    let inter = 0;
    for (const id of doc.titleWords) if (ids.has(id)) inter++;
    return ratio(wanted.size, doc.titleWords.length, inter);
  };
}
