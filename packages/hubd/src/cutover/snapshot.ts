import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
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
}

export interface HubCounts {
  work: number;
  kb: number;
  /** The work ETag epoch file content, or null when the hub has none yet. */
  epoch: string | null;
}

const mdIn = (dir: string): number => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".md") && !n.startsWith(".")).length : 0);

/** Work items (work/ dirs of each domain), KB entries (entries/ dirs) and the work epoch of a hub data dir. */
export function countHub(hubData: string): HubCounts {
  const base = join(hubData, "kb", "base", "domains");
  let work = 0;
  let kb = 0;
  if (existsSync(base)) for (const d of readdirSync(base)) { work += mdIn(join(base, d, "work")); kb += mdIn(join(base, d, "entries")); }
  const ef = join(hubData, "work-epoch");
  return { work, kb, epoch: existsSync(ef) ? readFileSync(ef, "utf8").trim() : null };
}

export function sha256File(file: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("error", fail).on("end", () => ok(h.digest("hex")));
  });
}

function listFiles(dir: string, base = dir): { path: string; bytes: number }[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    const st = statSync(p);
    return st.isDirectory() ? listFiles(p, base) : [{ path: relative(base, p).split(sep).join("/"), bytes: st.size }];
  });
}

/** tar the hub data dir into <backupDir>/snapshot.tar (system tar: GNU and BSD both take -cf/-C) and write a manifest with its sha256. Writes only inside backupDir. */
export async function snapshotHub(opts: { hubData: string; backupDir: string }): Promise<SnapshotManifest> {
  const data = realpathSync(resolve(opts.hubData));
  mkdirSync(opts.backupDir, { recursive: true });
  const backup = realpathSync(resolve(opts.backupDir));
  if (backup === data || backup.startsWith(data + sep)) throw new Error("backup dir must not be inside the hub data dir");
  const tar = join(backup, TAR_NAME);
  if (existsSync(tar)) throw new Error(`${tar} already exists; refusing to overwrite a backup (pick a new --backup-dir)`);
  execFileSync("tar", ["-cf", tar, "-C", dirname(data), basename(data)], { stdio: "pipe" });
  const manifest: SnapshotManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    tar: TAR_NAME,
    sha256: await sha256File(tar),
    bytes: statSync(tar).size,
    files: listFiles(data),
    counts: countHub(data),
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
