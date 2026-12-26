/** Fetch, verify and unpack a bundle. Ported from deploy/release/deploy-release.sh and scripts/auto-update.mjs (createReleaseVerifier). */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import path from "node:path";
import { bundleVersionOf, markVerified } from "./layout.js";

export interface ManifestBundle {
  version: string;
  url: string;
  sha256: string;
  publishedAt?: string;
}
export type Fetch = typeof fetch;
const SHA = /^[0-9a-f]{64}$/;
/** A bundle is a few tens of MB; anything past this is refused. */
const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
/** Hosts a release download may be redirected to (GitHub serves assets from its own CDN hosts). */
const REDIRECT_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

export class UpdateError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The one loopback test: the parsed hostname is exactly 127.0.0.1, localhost or [::1] (so `127.0.0.1.evil.com` is not loopback). */
function isLoopback(u: URL): boolean {
  return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
}
/** The manifest override rule shared by the user updater (wire.ts) and the root oneshot: a loopback url (http or https) or https on github.com. */
export function allowedManifestOverride(raw: string): boolean {
  try {
    const u = new URL(raw);
    return ((u.protocol === "http:" || u.protocol === "https:") && isLoopback(u)) || (u.protocol === "https:" && u.hostname === "github.com");
  } catch {
    return false;
  }
}
/** https always; http only for loopback (tests and local mirrors). Returns the parsed URL. */
function assertHttps(url: string, code: string, what: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new UpdateError(code, `the ${what} url is not a url`);
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback(u))) throw new UpdateError(code, `the ${what} url is not https`);
  return u;
}

/** Fails when the volume holding `dir` has less than `need` bytes free. */
function assertFreeSpace(dir: string, need: number): void {
  mkdirSync(dir, { recursive: true });
  try {
    const s = statfsSync(dir);
    if (s.bavail * s.bsize < need) throw new UpdateError("disk", "not enough free disk space for the update");
  } catch (e) {
    if (e instanceof UpdateError) throw e; // statfs unsupported: carry on
  }
}

/** The channel manifest's `bundle` entry (manifest schema 2), or null for a good manifest that has none: nothing to update to. */
export async function fetchBundleEntry(manifestUrl: string, f: Fetch, timeoutMs = 15_000): Promise<ManifestBundle | null> {
  assertHttps(manifestUrl, "manifest", "release manifest");
  let res: Response;
  try {
    res = await f(manifestUrl, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
  } catch {
    throw new UpdateError("manifest", "could not reach the release manifest");
  }
  if (!res.ok) throw new UpdateError("manifest", `the release manifest answered HTTP ${res.status}`);
  const m = (await res.json().catch(() => null)) as { schema?: unknown; components?: unknown; bundle?: Partial<ManifestBundle> } | null;
  const b = m?.bundle;
  const c = m?.components;
  const listed = !!c && typeof c === "object" && !Array.isArray(c) && Object.keys(c).length > 0;
  if (b === undefined && (m?.schema === 1 || m?.schema === 2) && listed) return null;
  if (!b || typeof b.version !== "string" || typeof b.url !== "string" || typeof b.sha256 !== "string" || !SHA.test(b.sha256))
    throw new UpdateError("manifest", "the release manifest is malformed");
  return { version: b.version, url: b.url, sha256: b.sha256, ...(typeof b.publishedAt === "string" ? { publishedAt: b.publishedAt } : {}) };
}

/** GET with redirects followed by hand: each hop must be https (loopback http for tests) and on the original host or a GitHub asset host. */
async function getFollowing(url: string, f: Fetch, signal: AbortSignal, what: string, code: string): Promise<Response> {
  let u = assertHttps(url, code, what);
  const origin = u.hostname;
  for (let hop = 0; hop < 5; hop++) {
    const r: Response = await f(u.toString(), { signal, redirect: "manual" }).catch(() => {
      throw new UpdateError(code === "download" ? "network" : code, `could not fetch the ${what}`);
    });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get("location");
      if (!loc) throw new UpdateError(code, `the ${what} redirected nowhere`);
      const next = assertHttps(new URL(loc, u).toString(), code, `redirected ${what}`);
      if (next.hostname !== origin && !REDIRECT_HOSTS.includes(next.hostname))
        throw new UpdateError(code, `the ${what} was redirected to an unexpected host (${next.hostname.slice(0, 60)})`);
      u = next;
      continue;
    }
    return r;
  }
  throw new UpdateError(code, `too many redirects fetching the ${what}`);
}

/** Download to `dest` over https (http only for loopback), capped at MAX_BUNDLE_BYTES. Returns the sha256 of what was written. */
export async function download(url: string, dest: string, f: Fetch, timeoutMs = 10 * 60_000): Promise<string> {
  const res = await getFollowing(url, f, AbortSignal.timeout(timeoutMs), "bundle", "download");
  if (!res.ok || !res.body) throw new UpdateError("download", `the bundle download answered HTTP ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? "0");
  if (len > MAX_BUNDLE_BYTES) throw new UpdateError("download", "the bundle is larger than the 200 MB limit");
  assertFreeSpace(path.dirname(dest), (len || MAX_BUNDLE_BYTES / 2) + 64 * 1024 * 1024);
  const hash = createHash("sha256");
  let size = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > MAX_BUNDLE_BYTES) return cb(new UpdateError("download", "the bundle is larger than the 200 MB limit"));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as never), cap, createWriteStream(dest, { mode: 0o600 }));
  return hash.digest("hex");
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
}

/** GitHub's own sha256 digest of a release asset, for a github.com release download url; undefined for any other host. */
async function githubDigest(url: string, f: Fetch): Promise<string | undefined> {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url);
  if (!m) return undefined;
  const [, owner, repo, tag, asset] = m;
  const res = await f(`https://api.github.com/repos/${owner}/${repo}/releases/tags/${tag}`, {
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "application/vnd.github+json" },
  }).catch(() => null);
  if (!res?.ok) throw new UpdateError("checksum", "could not read GitHub's digest of the bundle");
  const rel = (await res.json().catch(() => null)) as { draft?: boolean; assets?: { name?: string; digest?: string }[] } | null;
  const d = /^sha256:([0-9a-f]{64})$/.exec(rel?.assets?.find((a) => a?.name === asset)?.digest ?? "")?.[1];
  if (!d || rel?.draft) throw new UpdateError("checksum", "GitHub lists no sha256 digest for the bundle");
  return d;
}

/** The three sources must agree with the downloaded bytes: manifest, the `.sha256` asset, and (github) the release digest. */
export async function verifyBundle(
  file: string,
  entry: ManifestBundle,
  f: Fetch,
  digest: (url: string) => Promise<string | undefined> = (u) => githubDigest(u, f),
  log: (m: string) => void = () => {},
): Promise<void> {
  const actual = await sha256File(file);
  if (actual !== entry.sha256) throw new UpdateError("checksum", "the bundle does not match the sha256 in the release manifest");
  const res = await getFollowing(`${entry.url}.sha256`, f, AbortSignal.timeout(15_000), ".sha256 file", "checksum").catch(() => null);
  if (res?.ok) {
    const text = (await res.text()).trim().split(/\s+/)[0]?.toLowerCase();
    if (text !== actual) throw new UpdateError("checksum", "the bundle does not match its .sha256 file");
  } else if (!isLoopback(new URL(entry.url))) throw new UpdateError("checksum", "the bundle's .sha256 file could not be read");
  const g = await digest(entry.url);
  if (g === undefined) log("updater: GitHub digest check skipped (the bundle url is not a github.com release asset)");
  else if (g !== actual) throw new UpdateError("checksum", "the bundle does not match GitHub's digest");
}

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024, timeout: 5 * 60_000 }, (e, out) => (e ? reject(e) : resolve(String(out)))),
  );

/**
 * Pre-scan of the member list, BEFORE anything is written (tar -x would write through a symlink member that an earlier member planted):
 * absolute or `..` names are refused. Any symlink or hardlink member is refused outright: the bundle builder (scripts/install/build-install-bundle.mjs)
 * copies files with cpSync, so a bundle it made has no link members (the published main bundle has 0 symlinks and 0 hardlinks).
 * Types come from the first column of `tar -tv` and names from `tar -t` (same order), so no name is ever parsed out of a listing line.
 * checkTree keeps refusing symlinks and multi-linked files as a backstop after unpacking.
 * Names with a backslash or a newline/carriage return are refused here: tar -t escapes a newline, so the listed name is ambiguous.
 */
export async function inspectTar(file: string): Promise<void> {
  const bad = (): never => {
    throw new UpdateError("tar", "the bundle is not a readable tar.gz");
  };
  const names = (await run("tar", ["-tzf", file]).catch(bad)).split("\n").filter(Boolean);
  const lines = (await run("tar", ["-tvzf", file]).catch(bad)).split("\n").filter(Boolean);
  // A name with a newline splits into a continuation line that does not start like a listing line (type + permissions).
  if (lines.some((l) => !/^[-dlhbcps][rwxsStT-]{9}[ @+.]/.test(l))) throw new UpdateError("tar", "the bundle member list could not be read consistently");
  const types = lines.map((l) => l[0]);
  if (names.length !== types.length) throw new UpdateError("tar", "the bundle member list could not be read consistently");
  const links: string[] = [];
  names.forEach((raw, i) => {
    // tar -t escapes a newline as a literal backslash-n, so a backslash or a raw CR/LF in the listed name is refused outright.
    if (/[\\\r\n]/.test(raw)) throw new UpdateError("tar", "the bundle contains a member name with a backslash or a newline");
    if (raw.startsWith("/") || raw.split("/").includes("..")) throw new UpdateError("tar", `the bundle contains an unsafe path: ${raw.slice(0, 80)}`);
    const n = path.posix.normalize(raw).replace(/\/+$/, "");
    if (links.some((l) => n === l || n.startsWith(l + "/"))) throw new UpdateError("tar", `the bundle writes through a link: ${raw.slice(0, 80)}`);
    if (types[i] === "l" || types[i] === "h") throw new UpdateError("tar", `the bundle contains a link: ${raw.slice(0, 80)}`);
  });
}

const within = (dir: string, p: string): boolean => p === dir || p.startsWith(dir + path.sep);

/** Walks an unpacked tree with lstat: only files, directories and symlinks that stay inside `root`; setuid/setgid stripped, modes normalised. */
function checkTree(root: string): void {
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) {
        const t = readlinkSync(p);
        if (path.isAbsolute(t) || !within(root, path.resolve(dir, t))) throw new UpdateError("tar", "the bundle contains a link that points outside it");
      } else if (st.isDirectory()) {
        chmodSync(p, 0o755);
        walk(p);
      } else if (st.isFile()) {
        if (st.nlink > 1) throw new UpdateError("tar", "the bundle contains a hard link");
        chmodSync(p, st.mode & 0o111 ? 0o755 : 0o644); // drops setuid/setgid/sticky and group/world write
      } else throw new UpdateError("tar", "the bundle contains a special file");
    }
  };
  walk(root);
}

/**
 * Unpack into a fresh `.stage-*` dir under `versions` (never as another owner or with the archive's permissions), check every entry, make sure the
 * bundle's own version is `expected`, then rename to `<name>` and mark it verified. A single top-level directory is unwrapped.
 */
export async function unpack(file: string, versions: string, name: string, expected: string, archiveBytes = 0): Promise<string> {
  mkdirSync(versions, { recursive: true });
  assertFreeSpace(versions, Math.max(archiveBytes * 4, 64 * 1024 * 1024));
  const stage = mkdtempSync(path.join(versions, `.stage-${randomBytes(3).toString("hex")}-`));
  const final = path.join(versions, name);
  try {
    await run("tar", ["-xzf", file, "-C", stage, "--no-same-owner", "--no-same-permissions"]).catch(() => {
      throw new UpdateError("tar", "the bundle could not be unpacked");
    });
    const entries = readdirSync(stage, { withFileTypes: true });
    const src = entries.length === 1 && entries[0]!.isDirectory() ? path.join(stage, entries[0]!.name) : stage;
    checkTree(src);
    if (bundleVersionOf(src) !== expected) throw new UpdateError("version", "the bundle's own version is missing or does not match the manifest");
    chmodSync(src, 0o755);
    rmSync(final, { recursive: true, force: true });
    renameSync(src, final);
    markVerified(final);
    return final;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
