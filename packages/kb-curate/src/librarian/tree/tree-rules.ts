/**
 * tree-rules — the shared, pure rules that decide the shape of a section tree.
 * No I/O, no Math.random: every function is deterministic for its inputs. The
 * rebuild uses them now; incremental repair (leaf + ancestors) reuses them later.
 *
 * Vectors are plain number[]; callers pass raw embeddings. chooseSplit centres
 * them (removing the section's shared direction) before clustering, because
 * entries already placed in one section are all similar in raw cosine.
 */
import { createHash } from "node:crypto";
import { SECTION_TREE } from "@wolfpack/engine";
import { timeSlice, yieldToLoop } from "../sweep/yielder.js";

/** A long computation written once as a generator that yields at time-slice boundaries; run to the end here (sync) or with setImmediate between slices (async). */
type Steps<T> = Generator<void, T, void>;
function runSync<T>(g: Steps<T>): T {
  for (;;) {
    const n = g.next();
    if (n.done) return n.value;
  }
}
async function runAsync<T>(g: Steps<T>): Promise<T> {
  for (;;) {
    const n = g.next();
    if (n.done) return n.value;
    await yieldToLoop();
  }
}

export type Vec = number[];
export type TreeRules = {
  [K in keyof typeof SECTION_TREE.rules]: (typeof SECTION_TREE.rules)[K] extends boolean ? boolean : number;
};
export const DEFAULT_RULES: TreeRules = { ...SECTION_TREE.rules };

/**
 * Size above which a section is judged for a split, scaled to the domain size:
 * clamp(round(6 + 1.5*log2(max(domainSize, 8))), 12, 24). About 12 at 30 entries, 18 at 350.
 */
export function splitThresholdFor(domainSize: number): number {
  return Math.min(24, Math.max(12, Math.round(6 + 1.5 * Math.log2(Math.max(domainSize, 8)))));
}

/** Share of the section's members a split's groups cover (leftovers that did not join are not covered). */
export function splitCoverage(labels: number[]): number {
  return labels.length ? labels.filter((l) => l >= 0).length / labels.length : 0;
}

// ── seeded randomness ────────────────────────────────────────────────────────

/** mulberry32: a small seeded PRNG returning floats in [0, 1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stable 32-bit seed from strings (e.g. sorted member ids). */
export function hashSeed(...parts: Array<string | number>): number {
  const h = createHash("sha256").update(parts.join("\u0000")).digest();
  return h.readUInt32BE(0);
}

function shuffle<T>(a: T[], rand: () => number): T[] {
  const r = a.slice();
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

// ── vector helpers ───────────────────────────────────────────────────────────

const dot = (a: Vec, b: Vec) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const norm = (a: Vec) => Math.sqrt(dot(a, a));
export function unit(a: Vec): Vec {
  const n = norm(a);
  return n === 0 ? a.slice() : a.map((x) => x / n);
}
export function cosine(a: Vec, b: Vec): number {
  const na = norm(a),
    nb = norm(b);
  return na === 0 || nb === 0 ? 0 : dot(a, b) / (na * nb);
}
export function meanVec(vs: Vec[]): Vec {
  const m = new Array<number>(vs[0]?.length ?? 0).fill(0);
  for (const v of vs) for (let i = 0; i < m.length; i++) m[i] += v[i];
  return m.map((x) => x / Math.max(1, vs.length));
}

/** Subtract the mean, then unit-normalise each vector. */
export function centre(vectors: Vec[]): Vec[] {
  if (vectors.length === 0) return [];
  const m = meanVec(vectors);
  return vectors.map((v) => unit(v.map((x, i) => x - m[i])));
}

// ── k-means++ ────────────────────────────────────────────────────────────────

export interface KMeansResult {
  labels: number[];
  inertia: number;
}

function sqDist(a: Vec, b: Vec): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return s;
}

function* kmeansOnce(X: Vec[], k: number, rand: () => number, due: () => boolean, maxIter = 100): Steps<KMeansResult> {
  const n = X.length;
  const cents: Vec[] = [X[Math.floor(rand() * n)].slice()];
  while (cents.length < k) {
    if (due()) yield;
    const d = X.map((x) => Math.min(...cents.map((c) => sqDist(x, c))));
    const total = d.reduce((a, b) => a + b, 0);
    if (total === 0) {
      cents.push(X[Math.floor(rand() * n)].slice());
      continue;
    }
    let r = rand() * total,
      idx = 0;
    for (; idx < n - 1; idx++) {
      r -= d[idx];
      if (r <= 0) break;
    }
    cents.push(X[idx].slice());
  }
  let labels = new Array<number>(n).fill(0);
  for (let it = 0; it < maxIter; it++) {
    if (due()) yield;
    let changed = false;
    labels = X.map((x, i) => {
      let best = 0,
        bd = Infinity;
      for (let c = 0; c < k; c++) {
        const dd = sqDist(x, cents[c]);
        if (dd < bd) {
          bd = dd;
          best = c;
        }
      }
      if (best !== labels[i]) changed = true;
      return best;
    });
    for (let c = 0; c < k; c++) {
      const members = X.filter((_, i) => labels[i] === c);
      if (members.length) cents[c] = meanVec(members);
    }
    if (!changed && it > 0) break;
  }
  const inertia = X.reduce((s, x, i) => s + sqDist(x, cents[labels[i]]), 0);
  return { labels, inertia };
}

/** k-means with k-means++ seeding, best of nInit restarts. Labels are canonical
 *  (renumbered by first appearance) so equal partitions compare equal. */
export function kmeansPP(X: Vec[], k: number, seed: number, nInit = DEFAULT_RULES.nInit): KMeansResult {
  return runSync(kmeansSteps(X, k, seed, nInit, () => false));
}
function* kmeansSteps(X: Vec[], k: number, seed: number, nInit: number, due: () => boolean): Steps<KMeansResult> {
  const rand = rng(seed);
  let best: KMeansResult | null = null;
  for (let r = 0; r < nInit; r++) {
    const res = yield* kmeansOnce(X, k, rand, due);
    if (!best || res.inertia < best.inertia - 1e-12) best = res;
  }
  return { labels: canonical(best!.labels), inertia: best!.inertia };
}

function canonical(labels: number[]): number[] {
  const map = new Map<number, number>();
  return labels.map((l) => {
    if (!map.has(l)) map.set(l, map.size);
    return map.get(l)!;
  });
}

// ── quality measures ─────────────────────────────────────────────────────────

/** Per-point cosine silhouette (on unit vectors; distance = 1 - cos). */
function silhouettes(X: Vec[], labels: number[]): number[] {
  return runSync(silhouetteSteps(X, labels, () => false));
}
function* silhouetteSteps(X: Vec[], labels: number[], due: () => boolean): Steps<number[]> {
  const n = X.length;
  const ks = [...new Set(labels)];
  const D = (i: number, j: number) => 1 - dot(X[i], X[j]) / (norm(X[i]) * norm(X[j]) || 1);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (due()) yield;
    out.push(one(i));
  }
  return out;
  function one(i: number): number {
    const own = labels[i];
    const sizeOwn = labels.filter((l) => l === own).length;
    if (sizeOwn <= 1) return 0;
    let a = 0;
    for (let j = 0; j < n; j++) if (j !== i && labels[j] === own) a += D(i, j);
    a /= sizeOwn - 1;
    let b = Infinity;
    for (const k of ks) {
      if (k === own) continue;
      let s = 0,
        c = 0;
      for (let j = 0; j < n; j++)
        if (labels[j] === k) {
          s += D(i, j);
          c++;
        }
      if (c) b = Math.min(b, s / c);
    }
    if (!isFinite(b)) return 0;
    const m = Math.max(a, b);
    return m === 0 ? 0 : (b - a) / m;
  }
}
const mean = (s: number[]) => s.reduce((a, b) => a + b, 0) / Math.max(1, s.length);

/** Adjusted Rand Index between two labelings. */
export function ari(a: number[], b: number[]): number {
  const n = a.length;
  if (n < 2) return 1;
  const tab = new Map<string, number>();
  const ra = new Map<number, number>(),
    rb = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    tab.set(`${a[i]}|${b[i]}`, (tab.get(`${a[i]}|${b[i]}`) ?? 0) + 1);
    ra.set(a[i], (ra.get(a[i]) ?? 0) + 1);
    rb.set(b[i], (rb.get(b[i]) ?? 0) + 1);
  }
  const c2 = (x: number) => (x * (x - 1)) / 2;
  let sumT = 0,
    sumA = 0,
    sumB = 0;
  for (const v of tab.values()) sumT += c2(v);
  for (const v of ra.values()) sumA += c2(v);
  for (const v of rb.values()) sumB += c2(v);
  const expected = (sumA * sumB) / c2(n);
  const max = (sumA + sumB) / 2;
  if (max === expected) return 1;
  return (sumT - expected) / (max - expected);
}

// ── chooseSplit ──────────────────────────────────────────────────────────────

export interface SplitDecision {
  /** Group index per input vector (-1 = leftover: stays in the parent). */
  labels: number[];
  k: number;
  silhouette: number;
  /** Fraction of null replicates scoring at least as well. */
  p: number;
  /** Mean pairwise ARI across seeds/bootstraps. */
  stability: number;
  leftovers: number[];
}
export interface SplitRejected {
  split: null;
  reason: string;
  detail?: Record<string, number>;
}

/** Candidate ks: 2..kMax, widened with n so big sections can split finer. */
function maxKFor(n: number, rules: TreeRules): number {
  return Math.min(Math.max(rules.kMax, Math.ceil(n / rules.softMax)), Math.floor(n / rules.minGroup));
}

interface Fit {
  k: number;
  labels: number[];
  sil: number;
}

function* bestFit(Xc: Vec[], seed: number, rules: TreeRules, nInit: number, due: () => boolean): Steps<Fit | null> {
  let best: Fit | null = null;
  const kMax = maxKFor(Xc.length, rules);
  for (let k = rules.kMin; k <= kMax; k++) {
    if (k >= Xc.length) break;
    const { labels } = yield* kmeansSteps(Xc, k, seed + k, nInit, due);
    if (new Set(labels).size < 2) continue;
    const sil = mean(yield* silhouetteSteps(Xc, labels, due));
    if (!best || sil > best.sil + 1e-9) best = { k, labels, sil };
  }
  return best;
}

/**
 * K-MEANS split: the FALLBACK when the LLM proposal fails (llm-split.ts judgeSplit), and a diagnostic.
 * Decide whether (and how) to split a section's members. Deterministic.
 * Gates: size above splitAbove; centred best-silhouette beats a permutation
 * null (p < nullAlpha); the partition is stable across seeds and bootstraps
 * (mean ARI >= minAri); after leftover extraction every group has >= minGroup.
 */
export function chooseSplit(
  vectors: Vec[],
  memberIds: string[],
  rules: TreeRules = DEFAULT_RULES,
  opts: { ignoreSize?: boolean } = {},
): SplitDecision | SplitRejected {
  return runSync(chooseSplitSteps(vectors, memberIds, rules, opts, () => false));
}
/** The same decision, yielding to the event loop whenever a 15 ms time slice is spent (the hub path). */
export function chooseSplitAsync(
  vectors: Vec[],
  memberIds: string[],
  rules: TreeRules = DEFAULT_RULES,
  opts: { ignoreSize?: boolean } = {},
): Promise<SplitDecision | SplitRejected> {
  return runAsync(chooseSplitSteps(vectors, memberIds, rules, opts, timeSlice()));
}
function* chooseSplitSteps(
  vectors: Vec[],
  memberIds: string[],
  rules: TreeRules,
  /** Evaluate the evidence even at or below splitAbove (eval/diagnostics only). */
  opts: { ignoreSize?: boolean },
  due: () => boolean,
): Steps<SplitDecision | SplitRejected> {
  const n = vectors.length;
  if (n <= rules.splitAbove && !opts.ignoreSize) return { split: null, reason: "below-threshold" };
  const base = hashSeed(rules.seed, ...[...memberIds].sort());
  const Xc = centre(vectors);
  const fit = yield* bestFit(Xc, base, rules, rules.nInit, due);
  if (!fit) return { split: null, reason: "no-clustering" };

  // Null: independently permute each centred dimension (keeps marginals, kills structure).
  const rand = rng(base ^ 0x9e3779b9);
  const raw = centre(vectors).map((v) => v.slice());
  const dims = raw[0].length;
  let ge = 0;
  const reps = rules.nullReplicates;
  for (let r = 0; r < reps; r++) {
    const P: Vec[] = raw.map(() => new Array<number>(dims));
    for (let j = 0; j < dims; j++) {
      const col = shuffle(
        raw.map((v) => v[j]),
        rand,
      );
      for (let i = 0; i < n; i++) P[i][j] = col[i];
    }
    if (due()) yield;
    const nf = yield* bestFit(centre(P), base + 1000 + r, rules, 3, due);
    if (nf && nf.sil >= fit.sil) ge++;
  }
  const p = (ge + 1) / (reps + 1);
  if (p >= rules.nullAlpha) return { split: null, reason: "null-gate", detail: { p, silhouette: fit.sil } };

  // Stability: re-cluster with other seeds and on bootstrap resamples (labels
  // for out-of-sample points = nearest centroid of the resample's clustering).
  const aris: number[] = [];
  for (let r = 0; r < rules.stabilityRuns; r++) {
    const rr = rng(base + 77 + r);
    let labs: number[];
    if (r % 2 === 0) {
      labs = (yield* kmeansSteps(Xc, fit.k, base + 5000 + r, rules.nInit, due)).labels;
    } else {
      const idx = Xc.map(() => Math.floor(rr() * n));
      const sample = idx.map((i) => Xc[i]);
      const { labels: sl } = yield* kmeansSteps(sample, fit.k, base + 6000 + r, rules.nInit, due);
      const cents: Vec[] = [];
      for (let c = 0; c < fit.k; c++) {
        const m = sample.filter((_, i) => sl[i] === c);
        cents.push(m.length ? meanVec(m) : new Array(dims).fill(0));
      }
      labs = Xc.map((x) => {
        let b = 0,
          bd = Infinity;
        cents.forEach((c, ci) => {
          const d = sqDist(x, c);
          if (d < bd) {
            bd = d;
            b = ci;
          }
        });
        return b;
      });
    }
    aris.push(ari(fit.labels, labs));
  }
  const stability = aris.reduce((a, b) => a + b, 0) / aris.length;
  if (stability < rules.minAri) return { split: null, reason: "unstable", detail: { stability, p } };

  // Leftovers, then drop groups that fell below minGroup (their members become leftovers too).
  let labels = extractLeftovers(Xc, fit.labels, rules);
  for (;;) {
    const counts = new Map<number, number>();
    for (const l of labels) if (l >= 0) counts.set(l, (counts.get(l) ?? 0) + 1);
    const small = [...counts].filter(([, c]) => c < rules.minGroup).map(([l]) => l);
    if (!small.length) break;
    labels = labels.map((l) => (small.includes(l) ? -1 : l));
  }
  const groups = new Set(labels.filter((l) => l >= 0));
  if (groups.size < SECTION_TREE.minCoherentGroups) return { split: null, reason: "too-few-groups", detail: { p } };
  if (splitCoverage(labels) < SECTION_TREE.minCoverage) return { split: null, reason: "low-coverage", detail: { p, coverage: splitCoverage(labels) } };
  // Renumber groups by first appearance.
  const map = new Map<number, number>();
  labels = labels.map((l) => {
    if (l < 0) return -1;
    if (!map.has(l)) map.set(l, map.size);
    return map.get(l)!;
  });
  return {
    labels,
    k: groups.size,
    silhouette: fit.sil,
    p,
    stability,
    leftovers: labels.flatMap((l, i) => (l < 0 ? [i] : [])),
  };
}

export const isSplit = (d: SplitDecision | SplitRejected): d is SplitDecision => !("split" in d);

/** Mark entries that fit no group: negative silhouette or alone in their group. -1 = leftover. */
export function extractLeftovers(X: Vec[], labels: number[], rules: TreeRules = DEFAULT_RULES): number[] {
  const sil = silhouettes(X, labels);
  const sizes = new Map<number, number>();
  for (const l of labels) sizes.set(l, (sizes.get(l) ?? 0) + 1);
  return labels.map((l, i) => (sil[i] < rules.leftoverSilhouette || (sizes.get(l) ?? 0) <= 1 ? -1 : l));
}

// ── misplacement ─────────────────────────────────────────────────────────────

/**
 * Entries closer to another section's centroid than to their own (leave-one-out
 * own centroid) by more than the margin. `sections` maps id → member vectors.
 * Sections with fewer than 2 members are not targets. Deterministic order.
 */
export function findMisplaced(
  items: Array<{ id: string; vec: Vec; section: string }>,
  rules: TreeRules = DEFAULT_RULES,
  /** Only sections for which this returns true may be a target (e.g. same top-level section). */
  canMove: (from: string, to: string) => boolean = () => true,
): Array<{ id: string; from: string; to: string; own: number; better: number }> {
  const bySec = new Map<string, Array<{ id: string; vec: Vec }>>();
  for (const it of items) {
    if (!bySec.has(it.section)) bySec.set(it.section, []);
    bySec.get(it.section)!.push(it);
  }
  const cents = new Map<string, Vec>();
  for (const [s, m] of bySec) if (m.length >= 2) cents.set(s, unit(meanVec(m.map((x) => x.vec))));
  const out: Array<{ id: string; from: string; to: string; own: number; better: number }> = [];
  for (const it of items) {
    const members = bySec.get(it.section)!;
    if (members.length < 3) continue;
    const rest = members.filter((m) => m.id !== it.id).map((m) => m.vec);
    const own = cosine(unit(meanVec(rest)), it.vec);
    let to = "",
      better = -Infinity;
    for (const [s, c] of [...cents].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (s === it.section || !canMove(it.section, s)) continue;
      const sc = cosine(c, it.vec);
      if (sc > better) {
        better = sc;
        to = s;
      }
    }
    if (to && better > own + rules.misplacedMargin) out.push({ id: it.id, from: it.section, to, own, better });
  }
  return out;
}

// ── ids and labels ───────────────────────────────────────────────────────────

/** Deterministic child section id: hash of the domain and sorted member entry ids. */
export function hashSectionId(domain: string, memberIds: string[]): string {
  const h = createHash("sha256")
    .update(domain + "\u0000" + [...memberIds].sort().join("\u0000"))
    .digest("base64");
  return "sec-" + domain + "-" + h.replace(/[^A-Za-z0-9]/g, "").slice(0, 6);
}

const STOP = new Set(["and", "the", "of", "a", "an", "for", "to", "in", "on", "with", "&"]);
const tokens = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t && !STOP.has(t))
      .map((t) => t.replace(/s$/, "")),
  );

/**
 * True when a child label just restates its parent: the same words, or a
 * token overlap at or above restateJaccard. A narrower child ("Shipping Policy"
 * under "Task Creation Workflow and Shipping Policy") is NOT a restatement.
 */
export function restatesParent(child: string, parent: string, rules: TreeRules = DEFAULT_RULES): boolean {
  const c = tokens(child),
    p = tokens(parent);
  if (c.size === 0) return true;
  if (p.size === 0) return false;
  const inter = [...c].filter((t) => p.has(t)).length;
  const union = new Set([...c, ...p]).size;
  return inter / union >= rules.restateJaccard;
}

// ── validating an LLM-proposed partition ─────────────────────────────────────

/** A proposed division by member index: category names, their members, and the "doesn't fit" bucket. */
export interface ProposedPartition {
  names: string[];
  members: number[][];
  doesntFit: number[];
}

export interface CategoryReport {
  name: string;
  size: number;
  /** Members closer to their own category's (leave-one-out) centroid than to every other category's. */
  coherent: number;
  share: number;
  kept: boolean;
  why?: "too-few-coherent" | "low-share" | "over-limit" | "partial";
}
export interface PartitionDecision {
  /** Group index per input vector (-1 = leftover: stays in the parent). */
  labels: number[];
  k: number;
  /** The LLM's names for the surviving groups, in group order. */
  names: string[];
  categories: CategoryReport[];
  leftovers: number[];
}
export interface PartitionRejected {
  split: null;
  reason: string;
  categories: CategoryReport[];
  leftovers?: number[];
  /** When exactly one category survived: it as a one-group decision, so a second pass can try to find its partner among the leftovers. */
  single?: PartitionDecision;
}

/**
 * Vectors VALIDATE a proposed partition; they never assign. The section's vectors are centred (the shared
 * direction removed), then for every member: it is coherent if it is closer to its own category's centroid
 * (leave-one-out) than to every other category's. Incoherent members become leftovers. A category survives
 * with >= minGroup coherent members, keeping just those (a partly coherent category is kept as a smaller group,
 * flagged "partial" below llmMinCoherence, and dropped below llmMinPartialShare); the rest of it become leftovers, as do the members of a dropped
 * category and "doesn't fit" members. Fewer than two surviving categories: no split.
 * A member listed in several categories counts for the first; one listed nowhere is "doesn't fit".
 */
export function validatePartition(vectors: Vec[], proposal: ProposedPartition, rules: TreeRules = DEFAULT_RULES): PartitionDecision | PartitionRejected {
  const n = vectors.length;
  const seen = new Set<number>();
  // At most llmMaxCategories categories are honoured (the prompt asks for 2-5); the rest are reported as over-limit and their
  // members stay leftovers, so a runaway answer cannot fragment a section.
  // The LARGEST categories are the ones honoured (ties: the earlier one), not simply the first five the model wrote.
  const honoured = new Set(
    proposal.members
      .map((ms, c) => ({ c, size: ms.length }))
      .sort((a, b) => b.size - a.size || a.c - b.c)
      .slice(0, rules.llmMaxCategories)
      .map((x) => x.c),
  );
  const members = proposal.members.map((ms, c) => (honoured.has(c) ? ms : []));
  const cats = members.map((ms) => ms.filter((i) => i >= 0 && i < n && !seen.has(i) && (seen.add(i), true)));
  const X = centre(vectors);
  const cents = cats.map((ms) => (ms.length ? unit(meanVec(ms.map((i) => X[i]))) : null));
  const reports: CategoryReport[] = [];
  const coherentSets: number[][] = [];
  cats.forEach((ms, c) => {
    const good: number[] = [];
    for (const i of ms) {
      const rest = ms.filter((j) => j !== i);
      if (rest.length === 0) continue;
      const own = cosine(unit(meanVec(rest.map((j) => X[j]))), X[i]);
      let other = -Infinity;
      cents.forEach((cc, d) => {
        if (d !== c && cc) other = Math.max(other, cosine(cc, X[i]));
      });
      if (own > other) good.push(i);
    }
    const share = ms.length ? good.length / ms.length : 0;
    const overLimit = !honoured.has(c);
    // A category survives with >= minGroup coherent members AND at least llmMinPartialShare of what was proposed coherent;
    // its incoherent members are dropped to leftovers. Between llmMinPartialShare and llmMinCoherence it is flagged "partial".
    const kept = !overLimit && good.length >= rules.minGroup && share >= rules.llmMinPartialShare;
    reports.push({
      name: proposal.names[c] ?? `Category ${c + 1}`,
      size: ms.length || (proposal.members[c]?.length ?? 0),
      coherent: good.length,
      share,
      kept,
      why: kept
        ? share < rules.llmMinCoherence
          ? "partial"
          : undefined
        : overLimit
          ? "over-limit"
          : good.length < rules.minGroup
            ? "too-few-coherent"
            : "low-share",
    });
    coherentSets.push(kept ? good : []);
  });
  const survivors = reports.map((r, c) => (r.kept ? c : -1)).filter((c) => c >= 0);
  const decide = (chosen: number[]): PartitionDecision => {
    const labels = new Array<number>(n).fill(-1);
    chosen.forEach((c, g) => {
      for (const i of coherentSets[c]) labels[i] = g;
    });
    return {
      labels,
      k: chosen.length,
      names: chosen.map((c) => reports[c].name),
      categories: reports,
      leftovers: labels.flatMap((l, i) => (l < 0 ? [i] : [])),
    };
  };
  if (survivors.length < SECTION_TREE.minCoherentGroups) {
    // One or two survivors: the rest may still hide in the leftovers, so a second pass can try to complete the set.
    const one = survivors.length >= 1 ? decide(survivors) : undefined;
    return { split: null, reason: survivors.length === 0 ? "no-coherent-category" : "fewer-than-three-groups", categories: reports, single: one };
  }
  return decide(survivors);
}
export const isPartition = (d: PartitionDecision | PartitionRejected): d is PartitionDecision => !("split" in d);

// ── placing leftovers in their closest kept group ────────────────────────────

/**
 * The "join bar". After a partition is validated, each leftover joins the kept group whose centroid it is closest to, provided
 * (1) cos(entry, best) >= max(joinFloor, bar(best)), bar = the lowest leave-one-out cosine of best's own coherent members to
 *     their group (a within-group measure; validatePartition's coherence test instead compares a member's own group with the other
 *     categories' centroids built from all proposed members), and
 * (2) it beats the runner-up group by joinMargin (skipped with a single kept group).
 * Otherwise it stays a leftover. Centroids and bars come from the coherent members only, before any join. X are CENTRED vectors
 * (centre(vectors)); keptSets are member indexes per kept group. Never creates a group. Off with rules.joinLeftovers = false.
 */
export function joinLeftovers(
  X: Vec[],
  keptSets: number[][],
  leftovers: number[],
  rules: TreeRules = DEFAULT_RULES,
): { sets: number[][]; leftovers: number[]; joined: number } {
  const sets = keptSets.map((s) => [...s]);
  if (!rules.joinLeftovers || keptSets.length === 0 || leftovers.length === 0) return { sets, leftovers: [...leftovers], joined: 0 };
  const info = keptSets.map((ix) => {
    // leave-one-out mean of the other members = (S - x_i) / (g - 1); the group sum S is computed once
    const sum = new Array<number>(X[ix[0]]?.length ?? 0).fill(0);
    for (const i of ix) for (let d = 0; d < sum.length; d++) sum[d] += X[i][d];
    const loo = ix.length > 1 ? ix.map((i) => cosine(unit(sum.map((s, d) => (s - X[i][d]) / (ix.length - 1))), X[i])) : [];
    return { cent: unit(meanVec(ix.map((i) => X[i]))), thr: Math.max(ix.length > 1 ? Math.min(...loo) : -Infinity, rules.joinFloor) };
  });
  const still: number[] = [];
  let joined = 0;
  for (const e of leftovers) {
    const sc = info.map((x, g) => ({ g, s: cosine(x.cent, X[e]) })).sort((a, b) => b.s - a.s);
    const [b, s2] = [sc[0], sc[1]];
    if (b.s >= info[b.g].thr && (!s2 || b.s - s2.s >= rules.joinMargin)) {
      sets[b.g].push(e);
      joined++;
    } else still.push(e);
  }
  return { sets, leftovers: still, joined };
}

// ── depth-weighted stability (ancestor repair, work-wolfpack-JuiR9G5) ────────

/** 1 at a root, 0 at the deepest level that may still split (maxDepth - 1). */
function depthWeight(depth: number): number {
  const deepest = SECTION_TREE.maxDepth - 1;
  return Math.min(1, Math.max(0, 1 - depth / deepest));
}

/** The rules for restructuring a section at `depth`: stricter near the root (tuning.ts SECTION_TREE.rules depth*). */
export function rulesAtDepth(rules: TreeRules, depth: number): TreeRules {
  const w = depthWeight(depth);
  return {
    ...rules,
    splitAbove: Math.round(rules.splitAbove * (1 + w * rules.depthSplitAboveExtra)),
    minGroup: rules.minGroup + Math.round(w * rules.depthMinGroupExtra),
    llmMinCoherence: rules.llmMinCoherence + w * (rules.depthMaxCoherence - rules.llmMinCoherence),
  };
}

/** Share of a section's members a split must cover at `depth`. */
export function coverageAtDepth(rules: TreeRules, depth: number): number {
  return SECTION_TREE.minCoverage + depthWeight(depth) * (rules.depthMaxCoverage - SECTION_TREE.minCoverage);
}

/**
 * True when the members clearly fall into separate groups: the best k-means silhouette over the centred vectors reaches
 * rules.incoherentSilhouette. Deterministic; skipped (false) above diagnosticsMaxMembers to keep the work short.
 */
function clearlyIncoherent(vectors: Vec[], memberIds: string[], rules: TreeRules = DEFAULT_RULES): boolean {
  return runSync(incoherentSteps(vectors, memberIds, rules, () => false));
}
export function clearlyIncoherentAsync(vectors: Vec[], memberIds: string[], rules: TreeRules = DEFAULT_RULES): Promise<boolean> {
  return runAsync(incoherentSteps(vectors, memberIds, rules, timeSlice()));
}
function* incoherentSteps(vectors: Vec[], memberIds: string[], rules: TreeRules, due: () => boolean): Steps<boolean> {
  const n = vectors.length;
  if (n < rules.minGroup * 2 || n > rules.diagnosticsMaxMembers) return false;
  const X = centre(vectors);
  const base = hashSeed(rules.seed, ...[...memberIds].sort());
  for (let k = rules.kMin; k <= Math.min(rules.kMax, Math.floor(n / rules.minGroup)); k++) {
    const { labels } = yield* kmeansSteps(X, k, base + k, 5, due);
    if (new Set(labels).size < 2) continue;
    if (mean(yield* silhouetteSteps(X, labels, due)) >= rules.incoherentSilhouette) return true;
  }
  return false;
}

/** Apply joinLeftovers to a validated decision (labels/leftovers updated; reports unchanged). */
export function applyJoin(vectors: Vec[], d: PartitionDecision, rules: TreeRules = DEFAULT_RULES): { d: PartitionDecision; joined: number } {
  if (!rules.joinLeftovers || d.leftovers.length === 0) return { d, joined: 0 };
  const sets = d.names.map((_, g) => d.labels.flatMap((l, i) => (l === g ? [i] : [])));
  const r = joinLeftovers(centre(vectors), sets, d.leftovers, rules);
  if (r.joined === 0) return { d, joined: 0 };
  const labels = new Array<number>(vectors.length).fill(-1);
  r.sets.forEach((s, g) =>
    s.forEach((i) => {
      labels[i] = g;
    }),
  );
  return { d: { ...d, labels, leftovers: r.leftovers }, joined: r.joined };
}
