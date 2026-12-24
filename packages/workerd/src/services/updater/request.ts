/**
 * The update request a root-host workerd leaves for the root oneshot (deploy/update/updater-root.mjs). workerd cannot restart hubd or wolfd, so it
 * writes this file in its own state dir and starts `wolfpack-update@run.service` (polkit). The oneshot PARSES it, never executes it, and rejects
 * anything but exactly these fields: the bundle URL and sha come from the manifest, never from the request.
 */
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface UpdateRequest {
  channel: "stable" | "main";
  force: boolean;
  clearFailed: boolean;
}
export const REQUEST_FILE = "update-request.json";

export function parseUpdateRequest(text: string): { ok: true; request: UpdateRequest } | { ok: false; error: string } {
  if (text.length > 1024) return { ok: false, error: "the request is too large" };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, error: "the request is not JSON" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "the request is not an object" };
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => k !== "channel" && k !== "force" && k !== "clearFailed");
  if (extra.length) return { ok: false, error: "the request has a field that is not allowed" };
  if (o.channel !== "stable" && o.channel !== "main") return { ok: false, error: "channel must be stable or main" };
  if (typeof o.force !== "boolean" || typeof o.clearFailed !== "boolean") return { ok: false, error: "force and clearFailed must be booleans" };
  return { ok: true, request: { channel: o.channel, force: o.force, clearFailed: o.clearFailed } };
}

/** Atomic write (temp file + rename) so the oneshot never reads half a request. */
export function writeUpdateRequest(stateDir: string, r: UpdateRequest): string {
  mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, REQUEST_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ channel: r.channel, force: r.force, clearFailed: r.clearFailed }) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  return file;
}
export const MAX_REQUEST_BYTES = 1024;

/**
 * Root side: reads the request from a directory the workerd user can write. Opens without following a link and without blocking (a FIFO would hang
 * a plain open), requires a regular file of at most 1 KiB owned by `ownerUid` (when given), reads it, and UNLINKS it before anyone acts on it: a
 * replayed start finds no file and gets the plain defaults (no force, no clearFailed). Nothing from a refused file is echoed.
 * `missing` = no request file (a replay or a hand start); that is a plain run.
 */
export function takeUpdateRequest(
  stateDir: string,
  ownerUid?: number,
): { ok: true; request: UpdateRequest; missing: boolean } | { ok: false; error: string } {
  const file = path.join(stateDir, REQUEST_FILE);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: true, request: { channel: "stable", force: false, clearFailed: false }, missing: true };
    return { ok: false, error: "the request file cannot be opened (a link?)" };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, error: "the request is not a regular file" };
    if (st.size > MAX_REQUEST_BYTES) return { ok: false, error: "the request is too large" };
    if (ownerUid !== undefined && st.uid !== ownerUid) return { ok: false, error: "the request is not owned by the workerd user" };
    const buf = Buffer.alloc(MAX_REQUEST_BYTES + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const r = parseUpdateRequest(buf.subarray(0, n).toString("utf8"));
    return r.ok ? { ...r, missing: false } : r;
  } finally {
    closeSync(fd);
    try {
      unlinkSync(file); // consumed (or refused): never read twice
    } catch {
      /* gone */
    }
  }
}
