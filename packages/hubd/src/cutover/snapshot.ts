import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isLegacyInboxFile, loadWorkState, parseWorkFile } from "@wolfpack/kb/client";
import { listDomainDirs, listEntryIds } from "@wolfpack/kb/store";
import { workDir } from "@wolfpack/kb/shared";
import { hubRoots } from "../layout.js";
import { probeLive, type ProbeOptions } from "./probe.js";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const TAR_NAME = "snapshot.tar";
export const MANIFEST_NAME = "manifest.json";

export interface SnapshotManifest {
  version: 1;
  createdAt: string;
  tar: string;
  sha256: string;
  bytes: number;
  files: { path: string; bytes: number }[];
  /** Recorded at snapshot time; verify compares the data dir after apply with these. Absent in older manifests. */
  counts?: HubCounts;
  /** The work ledger file as it was at snapshot time; apply refuses when the hub data changed since. Absent in older manifests. */
  ledger?: { bytes: number; mtimeMs: number } | null;
  /** Symlinks under the data dir: tar keeps them, the file list does not follow them. */
  symlinks?: string[];
}

export interface HubCounts {
  /** Legacy work files (each domain work dir) that parse as items; legacy Inbox containers are not counted. */
  work: number;
  /** Items in the folded work ledger (what hubd serves work from). */
  ledger: number;
  /** KB entries: each domain entries dir under <hubData>/kb/base, listed with the kb store's listEntryIds. */
  kb: number;
  /** The work ETag epoch file content, or null when the hub has none yet. */
  epoch: string | null;
}

/** Counts read with the hub's own readers (kb client work parser and ledger fold, kb store entry listing). */
export function countHub(hubData: string): HubCounts {
  const roots = hubRoots(hubData);
  let work = 0;
  let kb = 0;
  for (const d of listDomainDirs(roots)) {
    kb += listEntryIds(roots, d, { skipDotFiles: true }).length;
    const wd = workDir(roots, d);
    if (!existsSync(wd)) continue;
    for (const f of readdirSync(wd)) {
      if (!f.endsWith(".md") || f.startsWith(".")) continue;
      const raw = readFileSync(join(wd, f), "utf8");
      if (isLegacyInboxFile(raw)) continue;
      if (parseWorkFile(raw, join(wd, f))) work++;
    }
  }
  const ef = join(hubData, "work-epoch");
  return { work, ledger: loadWorkState(roots).size, kb, epoch: existsSync(ef) ? readFileSync(ef, "utf8").trim() : null };
}

export function sha256File(file: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("error", fail).on("end", () => ok(h.digest("hex")));
  });
}

function listFiles(dir: string, base = dir, links: string[] = []): { path: string; bytes: number }[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) {
      links.push(relative(base, p).split(sep).join("/"));
      return [];
    }
    return st.isDirectory() ? listFiles(p, base, links) : [{ path: relative(base, p).split(sep).join("/"), bytes: st.size }];
  });
}

export const ledgerStat = (hubData: string): { bytes: number; mtimeMs: number } | null => {
  const f = join(hubData, "ledger", "work-events.jsonl");
  if (!existsSync(f)) return null;
  const st = statSync(f);
  return { bytes: st.size, mtimeMs: st.mtimeMs };
};

/** realpath of the nearest existing ancestor, with the missing tail re-appended. */
function realWithMissing(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  while (!existsSync(cur)) {
    tail.unshift(basename(cur));
    cur = dirname(cur);
  }
  return join(realpathSync(cur), ...tail);
}

/** tar the hub data dir into <backupDir>/snapshot.tar (system tar: GNU and BSD both take -cf/-C) and write a manifest with its sha256. Writes only inside backupDir. */
export async function snapshotHub(opts: { hubData: string; backupDir: string; live?: Omit<ProbeOptions, "hubData"> }): Promise<SnapshotManifest> {
  const data = realpathSync(resolve(opts.hubData));
  const want = realWithMissing(opts.backupDir);
  if (want === data || want.startsWith(data + sep)) throw new Error("backup dir must not be inside the hub data dir");
  if (opts.live) {
    const hits = await probeLive({ ...opts.live, hubData: data });
    if (hits.length) throw new Error(`the hub looks live: ${hits.join("; ")}. Stop it before taking the snapshot.`);
  }
  mkdirSync(opts.backupDir, { recursive: true });
  const backup = realpathSync(resolve(opts.backupDir));
  const tar = join(backup, TAR_NAME);
  if (existsSync(tar)) throw new Error(`${tar} already exists; refusing to overwrite a backup (pick a new --backup-dir)`);
  execFileSync("tar", ["-cf", tar, "-C", dirname(data), basename(data)], { stdio: "pipe" });
  const symlinks: string[] = [];
  const manifest: SnapshotManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    tar: TAR_NAME,
    sha256: await sha256File(tar),
    bytes: statSync(tar).size,
    files: listFiles(data, data, symlinks),
    counts: countHub(data),
    ledger: ledgerStat(data),
    ...(symlinks.length ? { symlinks } : {}),
  };
  writeFileSync(join(backup, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

/** Re-hash the tar and compare with the manifest. */
export async function verifySnapshot(backupDir: string): Promise<{ ok: boolean; problems: string[]; manifest?: SnapshotManifest }> {
  const mf = join(backupDir, MANIFEST_NAME);
  if (!existsSync(mf)) return { ok: false, problems: ["no manifest.json: take a snapshot first"] };
  let manifest: SnapshotManifest;
  try {
    manifest = JSON.parse(readFileSync(mf, "utf8")) as SnapshotManifest;
  } catch {
    return { ok: false, problems: ["manifest.json is not valid JSON"] };
  }
  const tar = join(backupDir, manifest.tar ?? TAR_NAME);
  if (!existsSync(tar)) return { ok: false, problems: ["snapshot tar is missing"], manifest };
  const got = await sha256File(tar);
  if (got !== manifest.sha256) return { ok: false, problems: [`snapshot tar sha256 differs from the manifest (${got.slice(0, 12)} != ${String(manifest.sha256).slice(0, 12)})`], manifest };
  return { ok: true, problems: [], manifest };
}
