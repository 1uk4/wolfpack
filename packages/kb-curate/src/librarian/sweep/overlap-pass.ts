/**
 * overlap-pass.ts — the sweep's overlap step: look-alike sections and stray entries, REPORT ONLY.
 *
 * Runs after a tick's main work. At most ONE domain per call (the one longest unscanned among those whose
 * inputs changed or whose hysteresis counters are still open). No model call: the vectors are the ones already
 * in the embed cache (an entry with none is skipped, never embedded). Nothing is merged or moved. The scan yields
 * to the event loop and is dropped, writing nothing, once the tick budget has passed. The result lands in the
 * den-local `_overlap-report.json` through curator-state (ops-state, never synced, not KB content).
 *
 * Cost when nothing changed: stat calls only. The per-domain signatures are memoised in module state, keyed on
 * the sections file stamp plus a stat-tuple digest of each domain's entry files; an entry is read and hashed
 * only when its own stamp changed.
 */
import { createHash } from "node:crypto";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { anchorIndex, entryContentHashes, entryStampDigest, readSections, sectionsFileStamp } from "@wolfpack/kb-store/store";
import type { EntryVector } from "../state/embed.js";
import { findOverlapsAsync } from "./overlap.js";
import { applyPass, needsScan, readOverlapReport, writeOverlapReport } from "./overlap-report.js";

export interface OverlapStepOptions {
  roots: KbRoots;
  /** Cached vectors only (never embeds); called once a domain really needs a scan. */
  loadVectors: () => Promise<EntryVector[]>;
  /** Wall-clock ms past which the step starts nothing new and drops a scan in flight (the tick's budget). */
  deadlineAt: number;
  /** The tree, when the caller already read it (default: read here, only when something may have changed). */
  sections?: Section[];
  notify?: (msg: string) => void;
}

export interface OverlapStepResult {
  /** The domain scanned this call (none: nothing needed a scan, or the budget was spent). */
  domain?: string;
  skipped?: "budget";
}

interface Memo {
  sectionsStamp: string;
  domains: string[];
  /** domain -> digest of its entry files' stat stamps */
  stamps: Record<string, string>;
  /** domain -> signature of its findings' inputs */
  signatures: Record<string, string>;
}
const memos = new Map<string, Memo>();

/** Settling passes allowed per domain while its signature stays the same (flipping findings near a threshold never settle on their own). */
const MAX_SETTLING_PASSES = 4;
/** key (den + domain) -> unchanged-signature passes run so far; in memory only, a restart may re-run one round. */
const settling = new Map<string, { signature: string; passes: number }>();
const settlingKey = (roots: KbRoots, d: string) => `${roots.denLocal}\0${d}`;
const isSettled = (roots: KbRoots, d: string, signature: string) => {
  const s = settling.get(settlingKey(roots, d));
  return !!s && s.signature === signature && s.passes >= MAX_SETTLING_PASSES;
};

/** Digest of what one domain's findings depend on: its sections (ids, parents, listed entries) and its entry contents (anchor and group lines included). */
function domainSignature(roots: KbRoots, domain: string, sections: Section[]): string {
  const h = createHash("sha256");
  const rows = sections
    .filter((s) => String(s.domain) === domain)
    .map((s) => [String(s.id), String(s.parent ?? ""), [...(s.entryIds ?? [])].sort()] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  h.update(JSON.stringify(rows));
  for (const [id, hash] of [...entryContentHashes(roots, domain)].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) h.update(`${id}:${hash}\n`);
  return h.digest("hex").slice(0, 16);
}

export async function runOverlapStep(opts: OverlapStepOptions): Promise<OverlapStepResult> {
  const { roots } = opts;
  const key = roots.denLocal;
  const report = readOverlapReport(roots);
  const sectionsStamp = sectionsFileStamp(roots);

  // Fast path: the same tree, the same entry stamps in every domain, nothing pending, nothing stale: stat calls only.
  const memo = memos.get(key);
  if (
    memo &&
    memo.sectionsStamp === sectionsStamp &&
    Object.keys(report.domains).every((d) => memo.domains.includes(d)) &&
    memo.domains.every(
      (d) => entryStampDigest(roots, d) === memo.stamps[d] && (!needsScan(report.domains[d], memo.signatures[d]) || isSettled(roots, d, memo.signatures[d])),
    )
  )
    return {};

  const sections = opts.sections ?? readSections(roots);
  const domains = [...new Set(sections.map((s) => String(s.domain)))].sort();
  const stamps: Record<string, string> = {};
  const signatures: Record<string, string> = {};
  for (const d of domains) {
    stamps[d] = entryStampDigest(roots, d);
    signatures[d] = domainSignature(roots, d, sections);
  }
  memos.set(key, { sectionsStamp, domains, stamps, signatures });

  let dirty = false;
  for (const d of Object.keys(report.domains))
    if (!domains.includes(d)) {
      delete report.domains[d];
      dirty = true;
    } // a domain that is gone
  const due = domains
    .filter((d) => needsScan(report.domains[d], signatures[d]) && !isSettled(roots, d, signatures[d]))
    .sort((a, b) => (report.domains[a]?.scannedAt ?? "").localeCompare(report.domains[b]?.scannedAt ?? "") || a.localeCompare(b));
  const domain = due[0];
  if (!domain) {
    if (dirty) writeOverlapReport(roots, report);
    return {};
  }
  const expired = () => Date.now() >= opts.deadlineAt;
  if (expired()) return { skipped: "budget" };

  const vectors = await opts.loadVectors();
  if (expired()) return { skipped: "budget" };

  const membership = new Map<string, string>();
  for (const s of sections) for (const id of s.entryIds ?? []) membership.set(id, String(s.id));
  const anchors = new Set<string>();
  const grouped = new Set<string>();
  for (const d of domains) {
    const ix = anchorIndex(roots, d);
    for (const id of ix.ids) anchors.add(id);
    for (const id of ix.grouped) grouped.add(id);
  }
  const found = await findOverlapsAsync(
    { sections, vectors: new Map(vectors.map((v) => [v.entryId, v.vector])), membership, anchors, grouped, domain },
    expired,
  );
  if (!found) return { skipped: "budget" };
  const prevSig = report.domains[domain]?.signature;
  const sk = settlingKey(roots, domain);
  const passes = prevSig === signatures[domain] ? (settling.get(sk)?.signature === prevSig ? settling.get(sk)!.passes : 0) + 1 : 0;
  settling.set(sk, { signature: signatures[domain], passes });
  report.domains[domain] = applyPass(
    report.domains[domain],
    { strays: found.strays, overlaps: found.overlaps, scannedAt: new Date().toISOString() },
    signatures[domain],
  );
  writeOverlapReport(roots, report);
  const d = report.domains[domain];
  opts.notify?.(
    `overlap: ${domain}: full check, pending ${Object.keys(d.pending).length}, missing ${Object.keys(d.missing).length}, ${passes === 0 ? "changed pass" : `settling pass ${passes}/${MAX_SETTLING_PASSES}`}, ${d.strays.length} stray(s), ${d.overlaps.length} overlapping pair(s) reported`,
  );
  if (passes >= MAX_SETTLING_PASSES)
    opts.notify?.(
      `overlap: ${domain}: settled after ${passes} passes; report frozen until the domain changes (pending ${Object.keys(d.pending).length}, missing ${Object.keys(d.missing).length})`,
    );
  return { domain };
}
