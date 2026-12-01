/**
 * overlap-report.ts — the persisted, hysteresis-filtered overlap report.
 *
 * A finding is published after PUBLISH_AFTER consecutive passes that see it and
 * removed after REMOVE_AFTER consecutive passes that miss it, so one noisy pass
 * never flips the report. Each domain also keeps the signature of the inputs it
 * last scanned (skip when unchanged and nothing is pending). A domain is scanned
 * in one go per call; there is no chunked pass.
 */
import { readFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { atomicWrite } from "@wolfpack/engine";
import type { KbRoots } from "../shared/index.js";
import type { OverlapPair, Stray } from "./overlap.js";

export const PUBLISH_AFTER = 2;
export const REMOVE_AFTER = 2;

export interface DomainOverlapReport {
  scannedAt: string;
  signature: string;
  strays: Stray[];
  overlaps: OverlapPair[];
  /** key -> consecutive passes seen, not yet published */
  pending: Record<string, number>;
  /** key -> consecutive passes absent, still published */
  missing: Record<string, number>;
}

export interface OverlapReport {
  generatedAt: string;
  domains: Record<string, DomainOverlapReport>;
}

export const overlapReportFile = (r: KbRoots) => join(r.denLocal, "sections", "_overlap-report.json");

export function emptyDomainReport(): DomainOverlapReport {
  return { scannedAt: "", signature: "", strays: [], overlaps: [], pending: {}, missing: {} };
}

export function readOverlapReport(roots: KbRoots): OverlapReport {
  try {
    const raw = JSON.parse(readFileSync(overlapReportFile(roots), "utf-8")) as {
      generatedAt?: string;
      domains?: Record<string, Partial<DomainOverlapReport>>;
    };
    const domains: Record<string, DomainOverlapReport> = {};
    for (const [name, d] of Object.entries(raw.domains ?? {})) domains[name] = { ...emptyDomainReport(), ...d };
    return { generatedAt: raw.generatedAt ?? "", domains };
  } catch {
    return { generatedAt: "", domains: {} };
  }
}

export function writeOverlapReport(roots: KbRoots, report: OverlapReport): void {
  const file = overlapReportFile(roots);
  mkdirSync(dirname(file), { recursive: true });
  atomicWrite(file, JSON.stringify({ ...report, generatedAt: new Date().toISOString() }, null, 2));
}

/**
 * True when the domain needs a scan: never scanned, inputs changed, or a finding is still
 * pending/missing. On a quiet KB an unchanged-signature scan counts as a pass, so a finding
 * seen once still reaches PUBLISH_AFTER (and a vanished one REMOVE_AFTER).
 */
export function needsScan(prev: DomainOverlapReport | undefined, signature: string): boolean {
  return (
    !prev ||
    prev.signature !== signature ||
    Object.keys(prev.pending ?? {}).length > 0 ||
    Object.keys(prev.missing ?? {}).length > 0
  );
}

type Finding = { key: string };

function merge<T extends Finding>(
  published: T[],
  seen: T[],
  pending: Record<string, number>,
  missing: Record<string, number>,
  nextPending: Record<string, number>,
  nextMissing: Record<string, number>,
): T[] {
  const seenByKey = new Map(seen.map((f) => [f.key, f]));
  const out = new Map<string, T>();
  for (const f of published) {
    const now = seenByKey.get(f.key);
    if (now) { out.set(f.key, now); continue; }
    const n = (missing[f.key] ?? 0) + 1;
    if (n < REMOVE_AFTER) { out.set(f.key, f); nextMissing[f.key] = n; }
  }
  for (const [key, f] of seenByKey) {
    if (out.has(key)) continue;
    const n = (pending[key] ?? 0) + 1;
    if (n >= PUBLISH_AFTER) out.set(key, f);
    else nextPending[key] = n;
  }
  return [...out.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Fold one complete pass of a domain into its report. */
export function applyPass(
  prev: DomainOverlapReport | undefined,
  pass: { strays: Stray[]; overlaps: OverlapPair[]; scannedAt: string },
  signature: string,
): DomainOverlapReport {
  const p = prev ?? emptyDomainReport();
  const pending: Record<string, number> = {};
  const missing: Record<string, number> = {};
  const strays = merge(p.strays, pass.strays, p.pending, p.missing, pending, missing);
  const overlaps = merge(p.overlaps, pass.overlaps, p.pending, p.missing, pending, missing);
  return { scannedAt: pass.scannedAt, signature, strays, overlaps, pending, missing };
}
