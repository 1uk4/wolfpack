/**
 * overlap-pass.ts — the sweep's overlap step: look-alike sections and stray entries, REPORT ONLY.
 *
 * Runs after a tick's main work. At most ONE domain per call (the one longest unscanned among those whose
 * inputs changed or whose hysteresis counters are still open); no model call (vectors come from the tick's
 * cached embedder); nothing is merged or moved. The result lands in the den-local `_overlap-report.json`
 * through curator-state (ops-state, never synced, not KB content).
 */
import { createHash } from "node:crypto";
import type { KbRoots } from "../shared/index.js";
import { anchorIndex, readSections } from "../store/index.js";
import { currentEntryHashes, type EntryVector } from "./embed.js";
import { findOverlaps } from "./overlap.js";
import { applyPass, needsScan, readOverlapReport, writeOverlapReport } from "./overlap-report.js";

export interface OverlapStepOptions {
  roots: KbRoots;
  /** The tick's vector loader (cached embedder); only called once a domain really needs a scan. */
  loadVectors: () => Promise<EntryVector[]>;
  /** Wall-clock ms past which the step starts nothing new (the tick's budget). */
  deadlineAt: number;
  notify?: (msg: string) => void;
}

export interface OverlapStepResult {
  /** The domain scanned this call (none: nothing needed a scan, or the budget was spent). */
  domain?: string;
  skipped?: "budget";
}

/** Digest of everything the findings depend on: the tree (ids, parents, listed entries) and the entry texts. */
function inputSignature(roots: KbRoots, sections: ReturnType<typeof readSections>): string {
  const h = createHash("sha256");
  const rows = sections
    .map((s) => [String(s.id), String(s.domain), String(s.parent ?? ""), [...(s.entryIds ?? [])].sort()] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  h.update(JSON.stringify(rows));
  h.update([...currentEntryHashes(roots)].sort().join(","));
  return h.digest("hex").slice(0, 16);
}

export async function runOverlapStep(opts: OverlapStepOptions): Promise<OverlapStepResult> {
  const { roots } = opts;
  const sections = readSections(roots);
  const domains = [...new Set(sections.map((s) => String(s.domain)))].sort();
  if (domains.length === 0) return {};
  const report = readOverlapReport(roots);
  const signature = inputSignature(roots, sections);
  const due = domains
    .filter((d) => needsScan(report.domains[d], signature))
    .sort((a, b) => (report.domains[a]?.scannedAt ?? "").localeCompare(report.domains[b]?.scannedAt ?? "") || a.localeCompare(b));
  const domain = due[0];
  if (!domain) return {};
  if (Date.now() >= opts.deadlineAt) return { skipped: "budget" };

  const vectors = await opts.loadVectors();
  if (Date.now() >= opts.deadlineAt) return { skipped: "budget" };

  const membership = new Map<string, string>();
  for (const s of sections) for (const id of s.entryIds ?? []) membership.set(id, String(s.id));
  const anchors = new Set<string>();
  const grouped = new Set<string>();
  for (const d of domains) {
    const ix = anchorIndex(roots, d);
    for (const id of ix.ids) anchors.add(id);
    for (const id of ix.grouped) grouped.add(id);
  }
  const found = findOverlaps({
    sections,
    vectors: new Map(vectors.map((v) => [v.entryId, v.vector])),
    membership,
    anchors,
    grouped,
    domain,
  });
  report.domains[domain] = applyPass(report.domains[domain], { strays: found.strays, overlaps: found.overlaps, scannedAt: new Date().toISOString() }, signature);
  writeOverlapReport(roots, report);
  const d = report.domains[domain];
  opts.notify?.(`overlap: ${domain}: ${d.strays.length} stray(s), ${d.overlaps.length} overlapping pair(s) reported`);
  return { domain };
}
