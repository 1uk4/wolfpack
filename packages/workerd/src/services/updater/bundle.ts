/** Fetch, verify and unpack a bundle. Ported from deploy/release/deploy-release.sh and scripts/auto-update.mjs (createReleaseVerifier). */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, createReadStream, createWriteStream, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import path from "node:path";

export interface ManifestBundle {
  version: string;
  url: string;
  sha256: string;
  publishedAt?: string;
}
export type Fetch = typeof fetch;
const SHA = /^[0-9a-f]{64}$/;

export class UpdateError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The channel manifest's `bundle` entry (manifest schema 2). */
export async function fetchBundleEntry(manifestUrl: string, f: Fetch, timeoutMs = 15_000): Promise<ManifestBundle> {
  let res: Response;
  try {
    res = await f(manifestUrl, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
  } catch {
    throw new UpdateError("manifest", "could not reach the release manifest");
  }
  if (!res.ok) throw new UpdateError("manifest", `the release manifest answered HTTP ${res.status}`);
  const b = ((await res.json().catch(() => null)) as { bundle?: Partial<ManifestBundle> } | null)?.bundle;
  if (!b || typeof b.version !== "string" || typeof b.url !== "string" || typeof b.sha256 !== "string" || !SHA.test(b.sha256))
    throw new UpdateError("manifest", "the release manifest has no bundle for this channel");
  return { version: b.version, url: b.url, sha256: b.sha256, ...(typeof b.publishedAt === "string" ? { publishedAt: b.publishedAt } : {}) };
}

/** Download to `dest` over https (http only for loopback, which tests and local mirrors use). Returns the sha256 of what was written. */
export async function download(url: string, dest: string, f: Fetch, timeoutMs = 10 * 60_000): Promise<string> {
  const u = new URL(url);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(loopback && u.protocol === "http:")) throw new UpdateError("download", "the bundle url is not https");
  const res = await f(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" }).catch(() => {
    throw new UpdateError("download", "could not download the bundle");
  });
  if (!res.ok || !res.body) throw new UpdateError("download", `the bundle download answered HTTP ${res.status}`);
  const hash = createHash("sha256");
  const tee = Readable.fromWeb(res.body as never);
  tee.on("data", (c: Buffer) => hash.update(c));
  await pipeline(tee, createWriteStream(dest, { mode: 0o600 }));
  return hash.digest("hex");
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
}

/** GitHub's own sha256 digest of a release asset, for a github.com release download url; undefined for any other host. */
export async function githubDigest(url: string, f: Fetch): Promise<string | undefined> {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url);
  if (!m) return undefined;
  const [, owner, repo, tag, asset] = m;
  const res = await f(`https://api.github.com/repos/${owner}/${repo}/releases/tags/${tag}`, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/vnd.github+json" } }).catch(() => null);
  if (!res?.ok) throw new UpdateError("checksum", "could not read GitHub's digest of the bundle");
  const rel = (await res.json().catch(() => null)) as { draft?: boolean; assets?: { name?: string; digest?: string }[] } | null;
  const d = /^sha256:([0-9a-f]{64})$/.exec(rel?.assets?.find((a) => a?.name === asset)?.digest ?? "")?.[1];
  if (!d || rel?.draft) throw new UpdateError("checksum", "GitHub lists no sha256 digest for the bundle");
  return d;
}

/** The three sources must agree with the downloaded bytes: manifest, the `.sha256` asset, and (github) the release digest. */
export async function verifyBundle(file: string, entry: ManifestBundle, f: Fetch, digest: (url: string) => Promise<string | undefined> = (u) => githubDigest(u, f)): Promise<void> {
  const actual = await sha256File(file);
  if (actual !== entry.sha256) throw new UpdateError("checksum", "the bundle does not match the sha256 in the release manifest");
  const res = await f(`${entry.url}.sha256`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (res?.ok) {
    const text = (await res.text()).trim().split(/\s+/)[0]?.toLowerCase();
    if (text !== actual) throw new UpdateError("checksum", "the bundle does not match its .sha256 file");
  } else if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(entry.url)) throw new UpdateError("checksum", "the bundle's .sha256 file could not be read");
  const g = await digest(entry.url);
  if (g !== undefined && g !== actual) throw new UpdateError("checksum", "the bundle does not match GitHub's digest");
}

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024, timeout: 5 * 60_000 }, (e, out) => (e ? reject(e) : resolve(String(out)))));

/** Refuse a tarball with absolute or `..` paths, or link members that point outside. Checked before anything is unpacked. */
export async function inspectTar(file: string): Promise<void> {
  const lines = (await run("tar", ["-tvzf", file]).catch(() => {
    throw new UpdateError("tar", "the bundle is not a readable tar.gz");
  })).split("\n").filter(Boolean);
  const names = (await run("tar", ["-tzf", file])).split("\n").filter(Boolean);
  for (const n of names) {
    if (n.startsWith("/") || n.split("/").includes("..")) throw new UpdateError("tar", `the bundle contains an unsafe path: ${n.slice(0, 80)}`);
  }
  for (const l of lines) {
    if (/^[lh]/.test(l)) {
      const target = / (?:->|link to) (.+)$/.exec(l)?.[1] ?? "";
      if (target.startsWith("/") || target.split("/").includes("..")) throw new UpdateError("tar", "the bundle contains a link that points outside it");
    } else if (!/^[-d]/.test(l)) throw new UpdateError("tar", "the bundle contains a special file");
  }
}

/** Unpack into `<versions>/<name>.partial` (0700) and rename to `<name>`. A single top-level directory is unwrapped. */
export async function unpack(file: string, versions: string, name: string): Promise<string> {
  mkdirSync(versions, { recursive: true });
  const stage = mkdtempSync(path.join(versions, `.stage-${randomBytes(3).toString("hex")}-`));
  const final = path.join(versions, name);
  try {
    await run("tar", ["-xzf", file, "-C", stage, "--no-same-owner"]);
    const entries = readdirSync(stage, { withFileTypes: true });
    const src = entries.length === 1 && entries[0]!.isDirectory() ? path.join(stage, entries[0]!.name) : stage;
    rmSync(final, { recursive: true, force: true });
    renameSync(src, final);
    chmodSync(final, 0o755);
    return final;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
