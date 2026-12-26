// boundary-allow: paths: <opsRoot>/inbox/<wolf>/ to <opsRoot>/parked/<wolf>/ (lane moves, receipts); never <kbBase>/domains.
/**
 * park — keep one bad contribution from blocking the sweep.
 *
 * Each contribution gets a time budget (SWEEP.runBudgetMs). An item that runs
 * over it is parked at once; an item that fails is retried on later ticks and
 * parked after SWEEP.maxAttempts. Parked items move from inbox/<wolf>/ to
 * parked/<wolf>/ (never synced back to wolves), get a receipt with the reason,
 * and wait for `wolfpack-kb unpark`.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type KbRoots, type ParsedContribution, inboxDir, parkedDir } from "@wolfpack/kb-store/shared";
import { writeStateAtomic } from "./curator-state.js";
import { writeReceipt } from "../produce/commit.js";

/** Thrown when a contribution runs past its time budget. */
export class BudgetExceeded extends Error {
  /** `scope` "sweep" is the outer tick budget; the default is the one item's budget. */
  constructor(ms: number, scope: "item" | "sweep" = "item", message?: string) {
    super(message ?? (scope === "sweep" ? `over the ${Math.round(ms / 1000)}s sweep time budget` : `over its ${Math.round(ms / 1000)}s time budget`));
    this.name = "BudgetExceeded";
  }
}

/** The outer budget aborted the sweep and it still had not ended at the hard cap: the tick stops waiting for it (the KB lock stays the overlap guard). */
export class SweepStuck extends BudgetExceeded {
  constructor(ms: number, waitedMs: number) {
    super(
      ms,
      "sweep",
      `over the ${Math.round(ms / 1000)}s sweep time budget; the aborted sweep has not ended after ${Math.round(waitedMs / 1000)}s, no longer waiting for it`,
    );
    this.name = "SweepStuck";
  }
}

/**
 * Run `fn` with an abort signal that fires after `ms`. Rejects with
 * BudgetExceeded at the deadline even if `fn` ignores the signal, so a
 * non-cooperative await (e.g. an embedding call) can't hold the sweep either.
 */
export async function withBudget<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new BudgetExceeded(ms);
      controller.abort(err);
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// ── attempt tracking (den-local, never synced) ──────────────────────────────

type Attempts = Record<string, { attempts: number; lastReason: string; overruns?: number }>;
const attemptsFile = (roots: KbRoots) => join(roots.denLocal, "sweep-attempts.json");

function readAttempts(roots: KbRoots): Attempts {
  const file = attemptsFile(roots);
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Attempts;
    throw new Error("not an object");
  } catch (err) {
    // Resetting counts lets a poison item retry forever: say so.
    console.warn(`sweep: ${file} is unreadable (${err instanceof Error ? err.message : err}); attempt counts reset`);
    return {};
  }
}

function writeAttempts(roots: KbRoots, a: Attempts): void {
  writeStateAtomic(attemptsFile(roots), JSON.stringify(a, null, 2));
}

/** Record a failed attempt; returns the attempt count so far. */
export function recordFailure(roots: KbRoots, c: ParsedContribution, reason: string): number {
  const a = readAttempts(roots);
  const prev = a[c.contentHash]?.attempts ?? 0;
  a[c.contentHash] = { ...a[c.contentHash], attempts: prev + 1, lastReason: reason };
  writeAttempts(roots, a);
  return prev + 1;
}

/** Record a budget overrun (not an attempt); returns the overrun count so far. */
export function recordOverrun(roots: KbRoots, c: ParsedContribution, reason: string): number {
  const a = readAttempts(roots);
  const prev = a[c.contentHash];
  const overruns = (prev?.overruns ?? 0) + 1;
  a[c.contentHash] = { attempts: prev?.attempts ?? 0, lastReason: reason, overruns };
  writeAttempts(roots, a);
  return overruns;
}

/** Forget attempts for a contribution (after success, park, or unpark). */
export function clearAttempts(roots: KbRoots, contentHash: string): void {
  const a = readAttempts(roots);
  if (!(contentHash in a)) return;
  delete a[contentHash];
  writeAttempts(roots, a);
}

// ── park / unpark ───────────────────────────────────────────────────────────

/** Move a contribution out of the inbox into parked/<wolf>/ with a receipt. */
export function park(roots: KbRoots, c: ParsedContribution, reason: string): void {
  if (existsSync(c.filePath)) {
    const dir = parkedDir(roots, c.from);
    mkdirSync(dir, { recursive: true });
    renameSync(c.filePath, join(dir, basename(c.filePath)));
  }
  writeReceipt(roots, c.from, c, "parked", `${reason}. Re-run with: wolfpack-kb unpark ${c.from}/${basename(c.filePath)}`, undefined, reason);
  clearAttempts(roots, c.contentHash);
}

export interface ParkedItem {
  wolf: string;
  file: string;
}

export function listParked(roots: KbRoots): ParkedItem[] {
  const base = join(roots.opsRoot, "parked");
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) =>
      readdirSync(join(base, d.name))
        .filter((f) => f.endsWith(".md"))
        .map((file) => ({ wolf: d.name, file })),
    );
}

/** Move parked items (all, or those matching "<wolf>/<file>" or "<wolf>") back to the inbox. */
export function unpark(roots: KbRoots, match?: string): ParkedItem[] {
  const picked = listParked(roots).filter((p) => !match || match === p.wolf || match === `${p.wolf}/${p.file}`);
  for (const p of picked) {
    const dest = inboxDir(roots, p.wolf);
    mkdirSync(dest, { recursive: true });
    renameSync(join(parkedDir(roots, p.wolf), p.file), join(dest, p.file));
  }
  return picked;
}
