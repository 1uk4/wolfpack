/** Small file helpers shared by the CLI's own state files (tokens, profiles, trust): atomic writes and owner-checked reads. */
import crypto from "node:crypto";
import fs from "node:fs";
import { CliError } from "./errors.js";

/** Create `dir` (0700 when new) and tighten it to 0700 if it exists looser. Only for dirs the CLI owns. */
export function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") return;
  if (fs.statSync(dir).mode & 0o077) {
    try {
      fs.chmodSync(dir, 0o700);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EPERM")
        throw new CliError("failed", `cannot make ${dir} private (chmod 700 not permitted); use a directory you own`);
      throw e;
    }
  }
}

/** Write via an exclusive temp file (`wx`, random suffix) and rename, so a reader never sees a half-written file. */
export function writeFileAtomic(file: string, data: string, mode = 0o600): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { flag: "wx", mode });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Read a file only if it is a regular file (never through a symlink), owned by `uid` and not group/world accessible.
 * Opens with O_NOFOLLOW and checks the same fd it reads. With `followConfiguredSymlink` (an explicitly configured path such
 * as a Docker/k8s secret mount) the path is realpath'd first and the resolved file is opened the same way. Returns undefined when missing; throws a plain Error with a
 * reason otherwise (callers wrap it).
 */
export function readOwnedPrivateFile(file: string, uid: number | undefined = process.getuid?.(), followConfiguredSymlink = false): string | undefined {
  let fd: number;
  if (followConfiguredSymlink) {
    try {
      file = fs.realpathSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  }
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    if (code === "ELOOP") throw new Error(`${file} is a symlink; refusing to follow it`);
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file} is not a regular file`);
    if (process.platform !== "win32") {
      if (uid !== undefined && st.uid !== uid) throw new Error(`${file} is not owned by the current user`);
      if (st.mode & 0o077) throw new Error(`${file} has permissions ${(st.mode & 0o777).toString(8)}; run chmod 600 ${file}`);
    }
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}
