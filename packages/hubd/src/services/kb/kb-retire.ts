/**
 * `hubd kb-retire --data-dir <dir> --id <entryId>... [--dry-run] [--force] [--port 3142] [--host 127.0.0.1]`
 *
 * Retires KB entries and removes the sections that retire empties, with the hub possibly serving.
 *  - Both modes refuse an anchored entry (a subject's pinned record) unless `--force`.
 *  - Dry run: reads only (no lock), prints the entries and the sections that would go.
 *  - Unknown ids: an error before anything is written.
 *  - Hub NOT running: takes the KB writer lock (`run/kb-writer.lock`, the one the curator and rebuild write under), then runs
 *    the librarian's retire (entry file moved to versions/, `entry_retired` + `section_removed` in the ledger, _sections.json,
 *    registry/INDEX/digest re-rendered).
 *  - Hub running (it holds that lock for its whole life, so this process cannot): the write goes through the owner route
 *    POST /v1/kb/entries/retire (confirm, reason), so it is ONE queue batch: versions/ snapshot, retired/, RETIRED.md, the delete, the
 *    sections the delete empties, and an `entry_managed` ledger line with actor and reason (plus `entry_retired`). Afterwards _sections.json
 *    is read (read-only) and each planned section is reported removed or kept. A short-lived owner console token is minted in the data dir
 *    and revoked afterwards (also on SIGINT/SIGTERM), like `hubd rebuild`.
 */
import { join } from "node:path";
import { anchorOf, pruneEmptySections, readSectionIndex, retireEntries, sectionsFile } from "@wolfpack/kb-curate/librarian";
import { entriesDir } from "@wolfpack/kb-store/shared";
import { declaredWorkspaces } from "../../ports/pack-file.js";
import { createTokenStore } from "../auth/auth.js";
import { acquireKbWriterLock, recoverKbCommit } from "./kb-commits.js";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { hubRoots } from "../../ports/layout.js";

/** The file as utf8; a missing file throws ENOENT, as readFileSync does (the sync port reads it as undefined). */
const readRequired = (files: SyncFilePort, path: string): string => {
  const text = files.read(path);
  if (text === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: "ENOENT" });
  return text;
};

export interface KbRetireOptions {
  /** Disk port; the real one by default. */
  files?: SyncFilePort;
  dataDir: string;
  ids: string[];
  dryRun?: boolean;
  /** Retire anchored entries too. */
  force?: boolean;
  /** Recorded in the ledger by the hub route; defaults to "kb-retire". */
  reason?: string;
  port?: number;
  host?: string;
}
export interface KbRetireReport {
  dryRun: boolean;
  /** "offline": wrote under the KB lock. "hub": went through the running hub. "dry-run": nothing written. */
  mode: "offline" | "hub" | "dry-run";
  retired: Array<{ entryId: string; domain: string; section: string }>;
  /** Sections gone (dry run: that would go). */
  sectionsRemoved: string[];
  /** Live path only: planned sections still in _sections.json after the commit (not an error). */
  sectionsKept: string[];
}

/** The commit went through but a later step failed: carries what was retired so the CLI can still print it. */
export class KbRetirePartialError extends Error {
  constructor(
    message: string,
    readonly report: KbRetireReport,
  ) {
    super(message);
    this.name = "KbRetirePartialError";
  }
}

const ENTRY_ID = /^kb-([a-z0-9]+)-[A-Za-z0-9]{7}$/;
const REASON = "kb-retire";

function sectionOfText(text: string): string {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  return /^section:\s*["']?([^"'\s]+)/m.exec(head)?.[1] ?? "";
}

function plan(opts: KbRetireOptions): KbRetireReport {
  const files = opts.files ?? createSyncFilePort();
  const roots = hubRoots(opts.dataDir);
  const ids = [...new Set(opts.ids)];
  const bad = ids.filter((id) => !ENTRY_ID.test(id));
  if (bad.length) throw new Error(`kb-retire: not entry ids (want kb-<domain>-<7id>): ${bad.join(", ")}; nothing written`);
  const declared = declaredWorkspaces(opts.dataDir);
  const undeclared = [...new Set(ids.map((id) => ENTRY_ID.exec(id)![1]!))].filter((d) => !Object.hasOwn(declared, d));
  if (undeclared.length) throw new Error(`kb-retire: domain(s) not declared in pack.yaml workspaces: ${undeclared.join(", ")}; nothing written`);
  const missing = ids.filter((id) => !files.exists(join(entriesDir(roots, ENTRY_ID.exec(id)![1]!), `${id}.md`)));
  if (missing.length) throw new Error(`kb-retire: unknown entry id(s): ${missing.join(", ")}; nothing written`);
  const texts = new Map(ids.map((id) => [id, readRequired(files, join(entriesDir(roots, ENTRY_ID.exec(id)![1]!), `${id}.md`))]));
  if (!opts.force) {
    const anchored = ids.flatMap((id) => {
      const key = anchorOf(texts.get(id)!);
      return key ? [`${id} (anchor ${key})`] : [];
    });
    if (anchored.length)
      throw new Error(
        `kb-retire: refusing to retire anchored entr${anchored.length === 1 ? "y" : "ies"}: ${anchored.join(", ")}. Anchored entries are pinned records; pass --force to retire them anyway. Nothing written`,
      );
  }
  const listedAll = readSectionIndex(roots);
  const retired = ids.map((entryId) => ({
    entryId,
    domain: ENTRY_ID.exec(entryId)![1]!,
    section: sectionOfText(texts.get(entryId)!) || listedAll.get(entryId) || "",
  }));
  const sectionsRemoved: string[] = [];
  for (const domain of new Set(retired.map((r) => r.domain))) {
    const mine = retired.filter((r) => r.domain === domain);
    const cands = new Set(mine.map((r) => r.section).filter(Boolean));
    sectionsRemoved.push(...pruneEmptySections(roots, domain, cands, true, new Set(mine.map((r) => r.entryId))));
  }
  return { dryRun: !!opts.dryRun, mode: "dry-run", retired, sectionsRemoved, sectionsKept: [] };
}

export async function kbRetire(opts: KbRetireOptions): Promise<KbRetireReport> {
  const rep = plan(opts);
  if (opts.dryRun) return rep;
  const roots = hubRoots(opts.dataDir);

  let lock: { release(): void } | undefined;
  try {
    lock = acquireKbWriterLock(opts.dataDir);
  } catch (e) {
    if (!/already has a writer/.test(e instanceof Error ? e.message : "")) throw e;
  }
  if (lock) {
    try {
      recoverKbCommit(roots, opts.dataDir);
      // Re-plan under the lock: nothing can change between this check and the write.
      const locked = plan(opts);
      retireEntries(
        roots,
        locked.retired.map((r) => r.entryId),
        { reason: REASON, force: opts.force },
      );
      return { ...locked, mode: "offline" };
    } finally {
      lock.release();
    }
  }

  const store = createTokenStore(opts.dataDir);
  const { token, tokenId } = store.redeem(store.mintPairingCode({ kind: "console", isOwner: true }).code, "hubd kb-retire (temporary)", "console");
  const revoke = () => {
    try {
      store.revoke(tokenId);
    } catch {
      /* best effort */
    }
  };
  const onSignal = () => {
    revoke();
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const rawHost = opts.host ?? "127.0.0.1";
  const base = `http://${rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost}:${opts.port ?? 3142}`;
  const call = async (path: string, body: unknown): Promise<any> => {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(base + path, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      } catch (e) {
        throw new Error(`cannot reach hubd at ${base} (${e instanceof Error ? e.message : e}); is --port/--host right?`);
      }
      if (res.status === 401 && attempt < 10) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      } // the hub picks up the new token within a moment
      if (!res.ok) throw new Error(`hubd answered ${res.status} on ${path}: ${(await res.text()).slice(0, 300)}`);
      return res.json();
    }
  };
  try {
    // One owner route, one queue batch: versions/ snapshot, retired/, RETIRED.md, delete, sections, ledger line with actor and reason.
    const body = { ids: rep.retired.map((r) => r.entryId), reason: opts.reason ?? REASON, ...(opts.force ? { force: true } : {}) };
    const pv = await call("/v1/kb/entries/retire", body); // preview: the hash of each entry, sent back so a change in between is refused
    await call("/v1/kb/entries/retire", {
      ...body,
      confirm: true,
      expect: Object.fromEntries((pv.entries as Array<{ id: string; hash: string }>).map((e) => [e.id, e.hash])),
    });
    const out: KbRetireReport = { ...rep, mode: "hub" };
    try {
      // readSections answers [] on a missing or unparsable file, which would read as every section removed: parse it here instead.
      const left = new Set(
        (JSON.parse(readRequired(opts.files ?? createSyncFilePort(), sectionsFile(roots))) as Array<{ id: unknown }>).map((s) => String(s.id)),
      );
      out.sectionsRemoved = rep.sectionsRemoved.filter((id) => !left.has(id));
      out.sectionsKept = rep.sectionsRemoved.filter((id) => left.has(id));
    } catch (e) {
      throw new KbRetirePartialError(`kb-retire: the hub retired the entries, but the sections could not be checked: ${e instanceof Error ? e.message : e}`, {
        ...out,
        sectionsRemoved: [],
        sectionsKept: [],
      });
    }
    return out;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    revoke();
  }
}

export function formatKbRetireReport(r: KbRetireReport): string[] {
  const p = (x: string) => x.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
  return [
    `kb-retire${r.dryRun ? " (dry run, nothing written)" : ` (${r.mode === "hub" ? "through the running hub" : "under the KB lock"})`}: ${r.retired.length} entr${r.retired.length === 1 ? "y" : "ies"} ${r.dryRun ? "would be retired" : "retired"}, ${r.sectionsRemoved.length} section(s) ${r.dryRun ? "would be removed" : "removed"}`,
    ...r.retired.map((x) => `  retire ${p(x.entryId)} [${p(x.domain)}] (section ${p(x.section) || "-"})`),
    ...r.sectionsRemoved.map((s) => `  remove section ${p(s)}`),
    ...r.sectionsKept.map((s) => `  kept section ${p(s)} (still in _sections.json)`),
  ];
}
