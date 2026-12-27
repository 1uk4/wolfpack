/**
 * rebuild-recover — finish an interrupted rebuild commit (under the KB lock) and
 * re-render the registry, digest and INDEX the commit would have rendered.
 * Shared by the sweep, the tick and the rebuild.
 */
import { join } from "node:path";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import {
  recoverRebuild,
  pendingJournalDomain,
  rebuildJournalFile,
  rebuildBadJournalFile,
  restoreRebuild,
  type RecoverResult,
  type RestoreResult,
  type CommitHooks,
  rebuildJournalPresent,
  rebuildBadJournalPresent,
  rebuildJournalMtimeMs,
  quarantineRebuildJournal,
  rebuildRestorePointDomain,
} from "@wolfpack/kb-store/store";
import { readState, removeState, writeState } from "../state/curator-state.js";
import { readLedger, foldRegistry } from "@wolfpack/kb-store/store";
import { renderRegistry } from "@wolfpack/kb-store/store";
import { renderDomainDigest, renderDomainIndex } from "../produce/domains.js";

/** Finishes a pending journal and re-renders. `n` is the writes finished; `quarantined` is true only if THIS call moved an unreadable journal aside. */
export function recoverAndRender(roots: KbRoots, notify?: (msg: string) => void, hooks: Pick<CommitHooks, "rename"> = {}): RecoverResult {
  const domain = pendingJournalDomain(roots);
  const r = recoverRebuild(roots, { notify, rename: hooks.rename });
  if (r.n > 0) {
    notify?.(`recovered an interrupted rebuild (${r.n} write(s) finished)`);
    renderRegistry(roots, foldRegistry(readLedger(roots)));
    if (domain) {
      renderDomainDigest(roots, domain);
      renderDomainIndex(roots, domain);
    }
  }
  return r;
}

/** Restore one domain from a rebuild backup, then re-render the registry, digest and INDEX. Caller holds the KB lock. */
export function restoreAndRender(
  roots: KbRoots,
  stamp: string,
  hooks: Pick<CommitHooks, "vectorOf" | "notify" | "rename"> = {},
): RestoreResult & { domain: string } {
  const r = restoreRebuild(roots, stamp, hooks);
  const domain = rebuildRestorePointDomain(roots, stamp);
  renderRegistry(roots, foldRegistry(readLedger(roots)));
  renderDomainDigest(roots, domain);
  renderDomainIndex(roots, domain);
  return { ...r, domain };
}

/** Consecutive failed runs before the journal may be quarantined. */
const RECOVER_MAX_FAILURES = 3;
/**
 * Quarantine rule (the simpler of the two options considered): a journal that fails recovery is only moved aside once it has
 * failed RECOVER_MAX_FAILURES runs AND is at least this old (file mtime), so three quick failures (full disk, a lock, a sync in
 * progress) cannot quarantine a journal that would recover minutes later. An UNREADABLE journal (parse error) is deterministic
 * and is quarantined at once by recoverRebuild. If the failure counter cannot be written the count is treated as max and the
 * age gate is skipped (see tryRecoverAndRender).
 */
export const RECOVER_MIN_JOURNAL_AGE_MS = 10 * 60_000;
/** A journal this old is reported as paused by status even with no failure record. */
const RECOVER_STALE_JOURNAL_MS = 15 * 60_000;
const failuresFile = (r: KbRoots) => join(r.denLocal, ".rebuild-recover-failures");
const failMarkerFile = (r: KbRoots) => join(r.denLocal, ".rebuild-recover-failed");
const readFailures = (r: KbRoots): number => {
  try {
    return Number(readState(failuresFile(r))) || 0;
  } catch {
    return 0;
  }
};

export interface RecoverOutcome {
  /** Writes finished (0 when there was nothing to do or recovery failed). */
  n: number;
  /** Set when a journal is present and recovery failed this run: the caller must SKIP the run (the tree may be half-committed). */
  failed?: string;
  /** True only when this run actually moved the journal to .rebuild-journal.bad (and it is verified gone). */
  quarantined?: boolean;
}
export interface TryRecoverHooks {
  /** Test seams. */
  rename?: (from: string, to: string) => void;
  writeCounter?: (path: string, text: string) => void;
  now?: () => number;
}

/** The note shown while an operator has not yet dealt with a quarantined journal; undefined when there is none. */
export function badJournalNote(roots: KbRoots): string | undefined {
  return rebuildBadJournalPresent(roots)
    ? `a quarantined rebuild journal is present (${rebuildBadJournalFile(roots)}): the last rebuild may be half-applied. Inspect it, run \`rebuild --restore <ts> --yes\` if needed, then delete the file`
    : undefined;
}

/** While a journal is present and recovery keeps failing: the paused state `kb status` shows (undefined when not paused). */
export function recoveryPausedNote(roots: KbRoots): string | undefined {
  if (!rebuildJournalPresent(roots)) return undefined;
  const n = readFailures(roots);
  // PAUSED whenever recovery has failed: a counter, or the marker written when the counter could not be, or - if even that could not
  // be written - a journal that has sat there longer than a healthy one ever does (the next run normally finishes it within minutes).
  let stale = false;
  try {
    stale = Date.now() - rebuildJournalMtimeMs(roots) > RECOVER_STALE_JOURNAL_MS;
  } catch {
    /* gone */
  }
  return n > 0 || readState(failMarkerFile(roots)) !== null || stale
    ? `sweep and tick are PAUSED: recovering the unfinished rebuild journal has failed ${n > 0 ? `${n} run(s) in a row` : "(failure count unavailable)"} (it is quarantined only after ${RECOVER_MAX_FAILURES} failures and ${RECOVER_MIN_JOURNAL_AGE_MS / 60_000} minutes). Fix the cause (disk, permissions) or inspect ${rebuildJournalFile(roots)}`
    : undefined;
}

/**
 * recoverAndRender for the sweep and the tick; it never throws. While a journal is present and recovery FAILS the
 * result says so (`failed`) and the caller must skip the run instead of placing entries into a half-committed tree.
 * One run = one attempt (the tick returns without calling the sweep when recovery failed, so it cannot count twice).
 * Quarantine (journal moved to .rebuild-journal.bad) needs RECOVER_MAX_FAILURES failed runs AND a journal at least
 * RECOVER_MIN_JOURNAL_AGE_MS old, and is only reported once the journal is verified gone; if the move fails the
 * counter is kept and the result is `failed` with "quarantine failed". If the failure counter cannot be WRITTEN the
 * count is treated as max and a quarantine is attempted at once (never loop forever on a journal we cannot count).
 * After a successful quarantine later runs proceed and report badJournalNote until an operator removes the file.
 */
export function tryRecoverAndRender(roots: KbRoots, notify?: (msg: string) => void, hooks: TryRecoverHooks = {}): RecoverOutcome {
  if (!rebuildJournalPresent(roots)) return { n: 0 };
  const now = hooks.now ?? Date.now;
  try {
    const r = recoverAndRender(roots, notify, { rename: hooks.rename });
    removeState(failuresFile(roots));
    removeState(failMarkerFile(roots));
    // recoverRebuild reports an unreadable journal it moved aside: that is a stop for this run, not a success
    if (r.quarantined) return { n: 0, failed: "the rebuild journal was unreadable and has been quarantined", quarantined: true };
    return { n: r.n };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    let count = readFailures(roots) + 1;
    let counterBroken = false;
    try {
      (hooks.writeCounter ?? writeState)(failuresFile(roots), String(count));
    } catch {
      counterBroken = true;
    }
    if (counterBroken) count = Math.max(count, RECOVER_MAX_FAILURES);
    let ageMs = 0;
    try {
      ageMs = now() - rebuildJournalMtimeMs(roots);
    } catch {
      /* gone */
    }
    // A future mtime (clock skew) gives a negative age: treat it as old, or the quarantine could never happen.
    const old = ageMs < 0 || ageMs >= RECOVER_MIN_JOURNAL_AGE_MS;
    const mayQuarantine = counterBroken || (count >= RECOVER_MAX_FAILURES && old);
    // Marker for `kb status` when the counter could not be written: the journal being present plus this file means "recovery failed".
    if (counterBroken) {
      try {
        writeState(failMarkerFile(roots), "1");
      } catch {
        /* status falls back to the journal's age */
      }
    }
    if (!mayQuarantine) {
      const shown = Math.min(count, RECOVER_MAX_FAILURES);
      const wait = count >= RECOVER_MAX_FAILURES ? `; quarantine waits until the journal is ${RECOVER_MIN_JOURNAL_AGE_MS / 60_000} minutes old` : "";
      notify?.(
        `rebuild recovery failed (${shown}/${RECOVER_MAX_FAILURES}): ${why}; this run is skipped (the tree may be half-committed), will retry next run${wait}`,
      );
      return { n: 0, failed: `rebuild recovery failed (${shown}/${RECOVER_MAX_FAILURES}): ${why}` };
    }
    let qerr = "";
    try {
      quarantineRebuildJournal(roots, hooks.rename);
    } catch (e) {
      qerr = e instanceof Error ? e.message : String(e);
    }
    if (!rebuildJournalPresent(roots)) {
      removeState(failuresFile(roots));
      removeState(failMarkerFile(roots));
      notify?.(
        `rebuild recovery failed ${count} runs in a row (${why}); the journal was moved to ${rebuildBadJournalFile(roots)}. This run is skipped; later runs continue, but check the KB with \`status\` (restore with \`rebuild --restore\` if needed)`,
      );
      return { n: 0, failed: `rebuild recovery failed ${count} runs in a row; journal quarantined`, quarantined: true };
    }
    // still there: the counter file stays, the sweep stays paused
    notify?.(
      `rebuild recovery failed (${why}) and the journal could not be quarantined${qerr ? ` (${qerr})` : ""}; the sweep stays paused until it is fixed or removed by an operator`,
    );
    return { n: 0, failed: `rebuild recovery failed (${why}); quarantine failed${qerr ? `: ${qerr}` : ""}` };
  }
}
