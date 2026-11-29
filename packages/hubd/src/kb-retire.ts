/**
 * `hubd kb-retire --data-dir <dir> --id <entryId>... [--dry-run] [--port 3142] [--host 127.0.0.1]`
 *
 * Retires KB entries and removes the sections that retire empties, with the hub possibly serving.
 *  - Dry run: reads only (no lock), prints the entries and the sections that would go.
 *  - Unknown ids: an error before anything is written.
 *  - Hub NOT running: takes the KB writer lock (`run/kb-writer.lock`, the one the curator, rehome and rebuild write under), then runs
 *    the librarian's retire (entry file moved to versions/, `entry_retired` + `section_removed` in the ledger, _sections.json,
 *    registry/INDEX/digest re-rendered).
 *  - Hub running (it holds that lock for its whole life, so this process cannot): the write goes through the hub's EXISTING operator routes,
 *    which write under the hub's own lock and queue and emit kb.changed (digest, console graph): POST /v1/kb/commits with a delete per
 *    entry (ledger `entry_retired`; no versions/ copy, unlike the offline path), then POST /v1/kb/sections/remove per emptied section (ledger `section_removed`). A short-lived
 *    owner console token is minted in the data dir and revoked afterwards, like `hubd rebuild`. No new route.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pruneEmptySections, readSections, retireEntries } from "@wolfpack/kb/librarian";
import { contentHash, entriesDir } from "@wolfpack/kb/shared";
import { createTokenStore } from "./auth.js";
import { acquireKbWriterLock, recoverKbCommit } from "./kb-commits.js";
import { hubRoots } from "./layout.js";

export interface KbRetireOptions {
  dataDir: string;
  ids: string[];
  dryRun?: boolean;
  port?: number;
  host?: string;
}
export interface KbRetireReport {
  dryRun: boolean;
  /** "offline": wrote under the KB lock. "hub": went through the running hub. "dry-run": nothing written. */
  mode: "offline" | "hub" | "dry-run";
  retired: Array<{ entryId: string; domain: string; section: string }>;
  sectionsRemoved: string[];
}

const ENTRY_ID = /^kb-([a-z0-9]+)-[A-Za-z0-9]{7}$/;
const REASON = "kb-retire";

function sectionOfText(text: string): string {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  return /^section:\s*["']?([^"'\s]+)/m.exec(head)?.[1] ?? "";
}

function plan(opts: KbRetireOptions): KbRetireReport {
  const roots = hubRoots(opts.dataDir);
  const ids = [...new Set(opts.ids)];
  const bad = ids.filter((id) => !ENTRY_ID.test(id));
  if (bad.length) throw new Error(`kb-retire: not entry ids (want kb-<domain>-<7id>): ${bad.join(", ")}; nothing written`);
  const missing = ids.filter((id) => !existsSync(join(entriesDir(roots, ENTRY_ID.exec(id)![1]!), `${id}.md`)));
  if (missing.length) throw new Error(`kb-retire: unknown entry id(s): ${missing.join(", ")}; nothing written`);
  const retired = ids.map((entryId) => {
    const domain = ENTRY_ID.exec(entryId)![1]!;
    return { entryId, domain, section: sectionOfText(readFileSync(join(entriesDir(roots, domain), `${entryId}.md`), "utf-8")) };
  });
  const sectionsRemoved: string[] = [];
  for (const domain of new Set(retired.map((r) => r.domain))) {
    const mine = retired.filter((r) => r.domain === domain);
    const cands = new Set(mine.map((r) => r.section).filter(Boolean));
    sectionsRemoved.push(...pruneEmptySections(roots, domain, cands, true, new Set(mine.map((r) => r.entryId))));
  }
  return { dryRun: !!opts.dryRun, mode: "dry-run", retired, sectionsRemoved };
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
      retireEntries(roots, locked.retired.map((r) => r.entryId), { reason: REASON });
      return { ...locked, mode: "offline" };
    } finally {
      lock.release();
    }
  }

  const store = createTokenStore(opts.dataDir);
  const { token, tokenId } = store.redeem(store.mintPairingCode({ kind: "console", isOwner: true }).code, "hubd kb-retire (temporary)", "console");
  const rawHost = opts.host ?? "127.0.0.1";
  const base = `http://${rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost}:${opts.port ?? 3142}`;
  const call = async (path: string, body: unknown, okStatus: number[] = []): Promise<void> => {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(base + path, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      } catch (e) {
        throw new Error(`cannot reach hubd at ${base} (${e instanceof Error ? e.message : e}); is --port/--host right?`);
      }
      if (res.status === 401 && attempt < 10) { await new Promise((r) => setTimeout(r, 500)); continue; } // the hub picks up the new token within a moment
      if (!res.ok && !okStatus.includes(res.status)) throw new Error(`hubd answered ${res.status} on ${path}: ${(await res.text()).slice(0, 300)}`);
      return;
    }
  };
  try {
    const changes = rep.retired.map((r) => {
      const file = join(entriesDir(roots, r.domain), `${r.entryId}.md`);
      return { op: "delete" as const, domain: r.domain, path: `entries/${r.entryId}.md`, contentHash: null, prevHash: contentHash(readFileSync(file, "utf-8")) };
    });
    const domainOfSection = new Map(readSections(roots).map((s) => [String(s.id), String(s.domain)]));
    await call("/v1/kb/commits", { changes });
    for (const id of rep.sectionsRemoved) {
      const domain = domainOfSection.get(id) ?? "";
      await call("/v1/kb/sections/remove", { domain, sectionId: id }, [404]); // 404: an earlier removal already took this parent
    }
  } finally {
    store.revoke(tokenId);
  }
  return { ...rep, mode: "hub" };
}

export function formatKbRetireReport(r: KbRetireReport): string[] {
  const p = (x: string) => x.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
  return [
    `kb-retire${r.dryRun ? " (dry run, nothing written)" : ` (${r.mode === "hub" ? "through the running hub" : "under the KB lock"})`}: ${r.retired.length} entr${r.retired.length === 1 ? "y" : "ies"} ${r.dryRun ? "would be retired" : "retired"}, ${r.sectionsRemoved.length} section(s) ${r.dryRun ? "would be removed" : "removed"}`,
    ...r.retired.map((x) => `  retire ${p(x.entryId)} [${p(x.domain)}] (section ${p(x.section) || "-"})`),
    ...r.sectionsRemoved.map((s) => `  remove section ${p(s)}`),
  ];
}
