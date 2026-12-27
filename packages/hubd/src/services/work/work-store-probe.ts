/** Pre-flight write probe for the work store: proves a domain's work dir is writable before a write appends to the ledger. */
import { randomBytes } from "node:crypto";
import { dirname, join, relative, isAbsolute } from "node:path";
import { workDir, type KbRoots } from "@wolfpack/kb-store/shared";
import { HubError } from "../../server/errors.js";
import { createSyncFilePort } from "../../ports/sync-files.js";

/** An error thrown by the PRE-FLIGHT probe: nothing was appended, so its message may say "nothing was changed". */
class ProbeError extends Error {
  readonly probe = true;
  constructor(readonly underlying: unknown) {
    super(underlying instanceof Error ? underlying.message : String(underlying));
    const c = (underlying as NodeJS.ErrnoException | undefined)?.code;
    if (typeof c === "string") (this as unknown as NodeJS.ErrnoException).code = c;
  }
}

/**
 * PRE-FLIGHT WRITE PROBE. A work write appends its ledger event first and writes the item .md after (kb work-ops), so a store that
 * cannot be written would leave a ledger-only item. Before any op that appends and writes a .md, create and remove a temp file in
 * the target domains/<d>/work dir; if that fails nothing has been appended and the errno is mapped (above). The ledger is never
 * truncated or rewritten. A failure AFTER a passing probe (ENOSPC mid-op...) can still leave an orphan; `hubd work-orphans` covers it.
 * Tests: hubd-readonly.test.ts "probe: ...".
 */
export type WorkStoreProbe = (dir: string, stopAt: string) => void;
/** A valid domain name is one path segment: no separators, dots-only or traversal can ever reach the join. */
const DOMAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Module-level disk port (threading it would touch every exported signature here). */
const files = createSyncFilePort();
const validDomain = (d: string): boolean => DOMAIN_NAME.test(d) && !d.includes("..");
const isDir = (p: string): boolean => files.isDirectory(p);
const defaultProbe: WorkStoreProbe = (dir, stopAt) => {
  // The dir may not exist yet (first item of a domain): probe the nearest existing ancestor (mkdir -p needs it writable), but
  // never climb to the hub's own KB root or out of it.
  let d = dir;
  while (!isDir(d)) {
    const up = dirname(d);
    const rel = relative(stopAt, up);
    if (up === d || up === stopAt || rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      throw Object.assign(new Error(`work store directory ${relative(stopAt, dir) || dir} has no existing parent below the KB root`), { code: "ENOENT" });
    }
    d = up;
  }
  const f = join(d, `.probe-${randomBytes(8).toString("hex")}`);
  files.writeExclusive(f, "");
  files.unlink(f);
};
let probeImpl: WorkStoreProbe = defaultProbe;
/** TEST SEAM: replace the probe (e.g. to throw an EROFS error). Returns a restore function. */
export function setWorkStoreProbe(p: WorkStoreProbe): () => void {
  const prev = probeImpl;
  probeImpl = p;
  return () => void (probeImpl = prev);
}
/** Probe `domains/<domain>/work` for writability. A domain name must be one plain segment (letters, digits, `.`, `_`, `-`; no leading dot, no `..`): invalid_request for a request, engine_error when it comes from ledger state. */
export function probeWorkStore(roots: KbRoots, domain: string, source: "request" | "ledger" = "request"): void {
  // A bad name in a REQUEST is the caller's mistake (400); a bad name already in the ledger is the hub's own state problem (engine_error).
  if (!validDomain(domain))
    throw new HubError(source === "ledger" ? "engine_error" : "invalid_request", source === "ledger" ? "internal hub error" : "invalid domain name");
  try {
    probeImpl(workDir(roots, domain), roots.kbBase);
  } catch (e) {
    throw new ProbeError(e);
  }
}
/** Startup sweep: remove stale `.probe-*` files (a crash between create and unlink) from every domains/<d>/work dir. Best effort; returns the count. */
export function sweepProbeFiles(roots: KbRoots): number {
  let n = 0;
  const base = join(roots.kbBase, "domains");
  let domains: string[] = [];
  try {
    domains = files.list(base);
  } catch {
    return 0;
  }
  for (const d of domains) {
    const dir = join(base, d, "work");
    try {
      if (files.kind(join(base, d)) === "symlink" || files.kind(dir) === "symlink") continue;
      for (const f of files.list(dir)) {
        if (!/^\.probe-[0-9a-f]+$/.test(f)) continue;
        try {
          files.unlink(join(dir, f));
          n++;
        } catch {
          /* read-only store: leave it */
        }
      }
    } catch {
      /* no work dir */
    }
  }
  return n;
}
