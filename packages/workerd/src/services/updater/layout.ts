/** On-disk layout of an install root: `versions/<v>/`, the `wolfpack` symlink (current), `previous`, first-run conversion, prune. */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { compareVersions } from "@wolfpack/client/runtime";

export const versionsDir = (root: string): string => path.join(root, "versions");
export const versionDir = (root: string, v: string): string => path.join(versionsDir(root), v);
export const currentLink = (root: string): string => path.join(root, "wolfpack");
export const previousLink = (root: string): string => path.join(root, "previous");

/** A bundle version is used as a directory name: refuse anything that could leave versions/. */
export const safeVersion = (v: string): boolean => /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(v) && !v.includes("..");

/** The version name a symlink points at (basename of its target under versions/), or null. */
export function linkVersion(root: string, link: string): string | null {
  try {
    const t = readlinkSync(link);
    const abs = path.resolve(path.dirname(link), t);
    return path.dirname(abs) === versionsDir(root) ? path.basename(abs) : null;
  } catch {
    return null;
  }
}
export const currentVersion = (root: string): string | null => linkVersion(root, currentLink(root));
export const previousVersion = (root: string): string | null => linkVersion(root, previousLink(root));

/** The bundle version stamped inside an unpacked bundle (versions.json `version`, else VERSION), or null. */
export function bundleVersionOf(dir: string): string | null {
  try {
    const v = (JSON.parse(readFileSync(path.join(dir, "versions.json"), "utf8")) as { version?: unknown }).version;
    if (typeof v === "string" && v) return v;
  } catch {
    /* fall through */
  }
  try {
    return readFileSync(path.join(dir, "VERSION"), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** Atomically point `link` at `target` (symlink next to it, then rename over). */
export function atomicSymlink(target: string, link: string): void {
  const tmp = `${link}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.new`;
  rmSync(tmp, { force: true });
  symlinkSync(target, tmp);
  renameSync(tmp, link);
}

/** A version dir is installable only with this marker, written after its bundle was verified (or after a plain install was converted). */
export const VERIFIED = ".verified";
export const markVerified = (dir: string): void => writeFileSync(path.join(dir, VERIFIED), "");
export const isVerified = (root: string, v: string): boolean => existsSync(path.join(versionDir(root, v), VERIFIED));

/**
 * First run: a plain `<root>/wolfpack` directory becomes `versions/<v>` plus the symlink. `v` is its stamped version, else `fallback`.
 * Returns the version now current, or null when there is nothing there (a fresh root). The new symlink is created under a temp name first, so the
 * only gap is between two renames; `repairLayout` closes a crash inside it at the next start.
 */
export function convertIfPlain(root: string, fallback: string): string | null {
  const cur = currentLink(root);
  let st;
  try {
    st = lstatSync(cur);
  } catch {
    return null;
  }
  if (st.isSymbolicLink()) return currentVersion(root);
  if (!st.isDirectory()) throw new Error(`${cur} is not a directory or a symlink`);
  let v = bundleVersionOf(cur) ?? fallback;
  if (!safeVersion(v)) v = fallback;
  mkdirSync(versionsDir(root), { recursive: true });
  let dest = versionDir(root, v);
  if (existsSync(dest)) dest = `${dest}-converted`;
  const tmp = `${cur}.${process.pid}.convert`;
  rmSync(tmp, { force: true });
  symlinkSync(path.join("versions", path.basename(dest)), tmp); // dangling until the dir is moved
  markVerified(cur); // before the first rename: a crash between the renames leaves a dest that repairLayout accepts
  try {
    renameSync(cur, dest);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  renameSync(tmp, cur);
  return path.basename(dest);
}

/**
 * Start-up repair: when versions/ has installs and `<root>/wolfpack` is missing or dangling (a crash inside the conversion or a pruned target),
 * point it at the newest verified version, else at `previous`. Returns the version it set, or null when nothing was wrong or nothing could be done.
 */
export function repairLayout(root: string): string | null {
  const cur = currentLink(root);
  let broken = false;
  try {
    const st = lstatSync(cur);
    broken = st.isSymbolicLink() && !existsSync(cur);
  } catch {
    broken = true;
  }
  if (!broken) return null;
  let all: string[] = [];
  try {
    all = readdirSync(versionsDir(root)).filter((n) => !n.startsWith(".") && isVerified(root, n));
  } catch {
    return null;
  }
  all.sort((a, b) => compareVersions(b, a) ?? (a < b ? 1 : -1));
  const prev = previousVersion(root);
  const pick = all[0] ?? (prev && existsSync(versionDir(root, prev)) ? prev : null);
  if (!pick) return null;
  atomicSymlink(path.join("versions", pick), cur);
  return pick;
}

/** Make `v` current; the version that was current becomes `previous`. */
export function switchTo(root: string, v: string): void {
  const was = currentVersion(root);
  if (was && was !== v) atomicSymlink(path.join("versions", was), previousLink(root));
  atomicSymlink(path.join("versions", v), currentLink(root));
}

/** Put `previous` back as current (and the version being left becomes previous, so a second rollback undoes the first). */
export function switchToPrevious(root: string): string | null {
  const prev = previousVersion(root);
  if (!prev || !existsSync(versionDir(root, prev))) return null;
  switchTo(root, prev);
  return prev;
}

/** Keep current, previous and one more (the newest other by version order, then by name). Dot-names are never versions; old `.stage-*` dirs are removed. */
export function prune(root: string): string[] {
  let all: string[];
  try {
    all = readdirSync(versionsDir(root));
  } catch {
    return [];
  }
  for (const n of all) if (n.startsWith(".stage-")) rmSync(path.join(versionsDir(root), n), { recursive: true, force: true });
  const versions = all.filter((n) => !n.startsWith("."));
  const keep = new Set([currentVersion(root), previousVersion(root)].filter((x): x is string => !!x));
  const others = versions.filter((n) => !keep.has(n)).sort((a, b) => compareVersions(b, a) ?? (a < b ? 1 : -1));
  const drop = others.slice(1);
  for (const n of drop) rmSync(versionDir(root, n), { recursive: true, force: true });
  return drop;
}

/** "bundle" when this process runs from the install root (versions/<v>, or the plain wolfpack dir before conversion), else "source". */
export function installKind(root: string, ownDir: string): "bundle" | "source" {
  try {
    const own = realpathSync(ownDir);
    const r = realpathSync(root);
    const inside = (d: string) => own === d || own.startsWith(d + path.sep);
    return inside(path.join(r, "versions")) || inside(path.join(r, "wolfpack")) ? "bundle" : "source";
  } catch {
    return "source";
  }
}

/** The version dir name `ownDir` lives in, when it is under `<root>/versions/`. */
export function ownVersionOf(root: string, ownDir: string): string | null {
  try {
    const rel = path.relative(realpathSync(versionsDir(root)), realpathSync(ownDir));
    const first = rel.split(path.sep)[0];
    return first && !first.startsWith("..") ? first : null;
  } catch {
    return null;
  }
}
