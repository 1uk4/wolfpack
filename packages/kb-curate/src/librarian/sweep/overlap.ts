/**
 * overlap.ts — report-only detection of stray entries and overlapping sections.
 *
 * Pure: no disk access. The caller supplies the section tree, the cached entry
 * vectors and the entry -> section membership (from _sections.json entryIds),
 * and gets findings back. Nothing is moved or merged here.
 *
 * One centroid definition: a section's centroid is the mean of its eligible
 * members' vectors (stored Section.centroid is never read). Only an entry's own
 * section uses leave-one-out, so an entry never vouches for itself.
 */
import type { Section } from "@wolfpack/kb-core/knowledge";
import { timeSlice, yieldToLoop } from "./yielder.js";

/** The slice of Section this module reads (a full Section is assignable). */
export type OverlapSection = Pick<Section, "id" | "domain" | "parent">;

const OVERLAP_THRESHOLDS = {
  /** Two same-domain sections whose centroids are this close overlap. */
  centroidCos: 0.85,
  /** ...or when this share of one section's entries (at least 2) sit closer to the other. */
  memberShare: 0.3,
  /** An entry is a stray (or counts toward a share) when another section beats its own by this much. */
  strayMargin: 0.1,
  /** Sections (and stray targets) need at least this many eligible entries. */
  minMembers: 3,
};
type OverlapThresholds = typeof OVERLAP_THRESHOLDS;

export interface Stray {
  /** stray|<entryId>; the target (`to`) is payload so a flipping target keeps one identity */
  key: string;
  entryId: string;
  domain: string;
  from: string;
  to: string;
  toDomain: string;
  crossDomain: boolean;
  fromScore: number;
  toScore: number;
}

export interface OverlapPair {
  key: string; // overlap|<a>|<b>, a < b
  domain: string;
  a: string;
  b: string;
  centroidCos: number;
  /** share of a's entries closer to b's centroid than to a's own (leave-one-out) by strayMargin; 0 under 2 such entries */
  aToB: number;
  bToA: number;
}

interface OverlapSkipped {
  noVector: number;
  anchors: number;
  grouped: number;
  tinySections: number;
}

export interface OverlapResult {
  strays: Stray[];
  overlaps: OverlapPair[];
  skipped: OverlapSkipped;
}

export interface OverlapInput {
  sections: OverlapSection[];
  /** entry id -> vector (cached embeddings) */
  vectors: Map<string, number[]>;
  /** entry id -> section id (direct membership) */
  membership: Map<string, string>;
  thresholds?: Partial<OverlapThresholds>;
  /** anchored entries (anchorIndex().ids): never judged */
  anchors?: Set<string>;
  /** entries under another entry (anchorIndex().grouped): never judged */
  grouped?: Set<string>;
  /** scan only this domain as the source; other domains still serve as stray targets */
  domain?: string;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** cosine from a precomputed dot product and the two norms; 0 when undefined or non-finite */
const cosOf = (d: number, na: number, nb: number) => {
  if (!(na > 0 && nb > 0)) return 0;
  const c = d / (na * nb);
  return Number.isFinite(c) ? c : 0;
};

interface Member {
  id: string;
  v: number[];
  norm: number;
}
interface Live {
  sec: OverlapSection;
  ms: Member[];
  sum: number[];
  sumNorm: number;
  sumSq: number;
}
interface Scored {
  m: Member;
  own: number;
  to: number[];
}

/** Run the scan to the end without yielding. */
export function findOverlaps(input: OverlapInput): OverlapResult {
  const it = overlapSteps(input);
  for (;;) {
    const n = it.next();
    if (n.done) return n.value;
  }
}

/**
 * The same scan, yielding to the event loop whenever its 15 ms time slice is spent (checked per member row and per section pair). `stop` is checked at each yield: when it
 * returns true the scan is dropped and null comes back (the caller writes nothing).
 */
export async function findOverlapsAsync(input: OverlapInput, stop: () => boolean = () => false): Promise<OverlapResult | null> {
  const it = overlapSteps(input);
  if (stop()) return null; // the budget may have run out while the input was built: start nothing
  for (;;) {
    const n = it.next();
    if (n.done) return n.value;
    await yieldToLoop();
    if (stop()) return null;
  }
}

function* overlapSteps(input: OverlapInput): Generator<void, OverlapResult, void> {
  const due = timeSlice();
  const t = { ...OVERLAP_THRESHOLDS, ...input.thresholds };
  const skipped: OverlapSkipped = { noVector: 0, anchors: 0, grouped: 0, tinySections: 0 };
  const secById = new Map(input.sections.map((s) => [s.id as string, s]));
  const inScopeDomain = (domain: string) => !input.domain || domain === input.domain;

  // eligible members per section (usable = non-empty, finite, non-zero vector)
  const members = new Map<string, Member[]>();
  for (const entryId of [...input.membership.keys()].sort(byId)) {
    if (due()) yield;
    const sid = input.membership.get(entryId)!;
    const sec = secById.get(sid);
    if (!sec) continue;
    const inScope = inScopeDomain(sec.domain);
    if (input.anchors?.has(entryId)) {
      if (inScope) skipped.anchors++;
      continue;
    }
    if (input.grouped?.has(entryId)) {
      if (inScope) skipped.grouped++;
      continue;
    }
    const v = input.vectors.get(entryId);
    const sq = v && v.length > 0 ? dot(v, v) : 0;
    if (!v || !(sq > 0) || !Number.isFinite(sq)) {
      if (inScope) skipped.noVector++;
      continue;
    }
    if (!members.has(sid)) members.set(sid, []);
    members.get(sid)!.push({ id: entryId, v, norm: Math.sqrt(sq) });
  }

  // live sections: enough members of one dimension; precompute the sum vector once
  const live: Live[] = [];
  for (const sec of [...input.sections].sort((a, b) => byId(a.id, b.id))) {
    if (due()) yield;
    const all = members.get(sec.id) ?? [];
    const dim = all[0]?.v.length ?? 0;
    const ms = all.filter((m) => m.v.length === dim); // a stray-dimension vector cannot be summed
    if (ms.length < t.minMembers) {
      if (all.length > 0 && inScopeDomain(sec.domain)) skipped.tinySections++;
      continue;
    }
    const sum = new Array<number>(dim).fill(0);
    for (const m of ms) for (let i = 0; i < dim; i++) sum[i] += m.v[i];
    const sumSq = dot(sum, sum);
    live.push({ sec, ms, sum, sumNorm: Math.sqrt(sumSq), sumSq });
  }

  // ancestors per section, so relatedness is a set lookup. The 64-step cap only guards a parent cycle.
  const ancestors = new Map<string, Set<string>>();
  for (const l of live) {
    const up = new Set<string>();
    let cur = secById.get(l.sec.id)?.parent as string | null | undefined;
    for (let n = 0; cur && n < 64; n++) {
      up.add(cur);
      cur = secById.get(cur)?.parent as string | null | undefined;
    }
    ancestors.set(l.sec.id, up);
  }
  const related = (a: string, b: string) => !!(ancestors.get(a)?.has(b) || ancestors.get(b)?.has(a));

  // scores: member -> cos to every live section's centroid; its own section by leave-one-out.
  // |sum - v|^2 and dot(v, sum - v) follow from dot(v, sum), so each score is one O(dim) dot.
  const scored = new Map<Live, Scored[]>();
  for (let oi = 0; oi < live.length; oi++) {
    const own = live[oi];
    if (!inScopeDomain(own.sec.domain)) continue;
    const rows: Scored[] = [];
    for (const m of own.ms) {
      if (due()) yield;
      const sq = m.norm * m.norm;
      const dOwn = dot(m.v, own.sum);
      const looSq = own.sumSq - 2 * dOwn + sq;
      const ownScore = cosOf(dOwn - sq, m.norm, looSq > 0 ? Math.sqrt(looSq) : 0);
      const to = live.map((o, j) => (j === oi ? ownScore : o.ms[0].v.length === m.v.length ? cosOf(dot(m.v, o.sum), m.norm, o.sumNorm) : 0));
      rows.push({ m, own: ownScore, to });
    }
    scored.set(own, rows);
  }

  // ── strays ────────────────────────────────────────────────────────────────
  const strays: Stray[] = [];
  for (let oi = 0; oi < live.length; oi++) {
    const own = live[oi];
    for (const row of scored.get(own) ?? []) {
      if (due()) yield;
      let best = -1;
      for (let j = 0; j < live.length; j++) {
        if (j === oi || related(own.sec.id, live[j].sec.id)) continue;
        if (best < 0 || row.to[j] > row.to[best]) best = j; // live is id-sorted: the first wins a tie
      }
      if (best >= 0 && row.to[best] - row.own >= t.strayMargin) {
        const target = live[best].sec;
        strays.push({
          key: `stray|${row.m.id}`,
          entryId: row.m.id,
          domain: own.sec.domain,
          from: own.sec.id,
          to: target.id,
          toDomain: target.domain,
          crossDomain: target.domain !== own.sec.domain,
          fromScore: round(row.own),
          toScore: round(row.to[best]),
        });
      }
    }
  }

  // ── overlapping pairs (same domain, unrelated) ────────────────────────────
  /** share of x's members closer to live[yi] by strayMargin; 0 unless at least 2 such members */
  const share = (x: Live, yi: number) => {
    const rows = scored.get(x)!;
    let closer = 0;
    for (const r of rows) if (r.to[yi] - r.own >= t.strayMargin) closer++;
    return closer >= 2 ? closer / rows.length : 0;
  };
  const overlaps: OverlapPair[] = [];
  for (let i = 0; i < live.length; i++) {
    const a = live[i];
    if (!inScopeDomain(a.sec.domain)) continue;
    if (due()) yield;
    for (let j = i + 1; j < live.length; j++) {
      if (due()) yield;
      const b = live[j]; // live is sorted by id, so a < b
      if (a.sec.domain !== b.sec.domain || related(a.sec.id, b.sec.id)) continue;
      const centroidCos = a.sum.length === b.sum.length ? cosOf(dot(a.sum, b.sum), a.sumNorm, b.sumNorm) : 0;
      const aToB = share(a, j);
      const bToA = share(b, i);
      if (centroidCos >= t.centroidCos || aToB >= t.memberShare || bToA >= t.memberShare) {
        overlaps.push({
          key: `overlap|${a.sec.id}|${b.sec.id}`,
          domain: a.sec.domain,
          a: a.sec.id,
          b: b.sec.id,
          centroidCos: round(centroidCos),
          aToB: round(aToB),
          bToA: round(bToA),
        });
      }
    }
  }

  strays.sort((x, y) => byId(x.key, y.key));
  overlaps.sort((x, y) => byId(x.key, y.key));
  return { strays, overlaps, skipped };
}
