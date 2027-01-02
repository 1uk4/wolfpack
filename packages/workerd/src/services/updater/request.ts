/**
 * The update request a root-host workerd leaves for the root oneshot (deploy/update/updater-root.mjs). workerd cannot restart hubd or wolfd, so it
 * writes this file in its own state dir and starts `wolfpack-update@run.service` (polkit). The oneshot PARSES it, never executes it, and rejects
 * anything but exactly these fields: the bundle URL and sha come from the manifest, never from the request.
 */
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface UpdateRequest {
  channel: "stable" | "main";
  force: boolean;
  clearFailed: boolean;
}
const REQUEST_FILE = "update-request.json";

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

export const DRAINING_ONESHOT = "wolfpack-oneshot-drains-wolves";

export function oneshotDrains(root: string): boolean {
  try {
    return readFileSync(path.join(root, "update", "core.mjs"), "utf8").includes(DRAINING_ONESHOT);
  } catch {
    return false;
  }
}

function writeAtomic(stateDir: string, name: string, text: string): string {
  mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
  return file;
}

/** Atomic write (temp file + rename) so the oneshot never reads half a request. */
export function writeUpdateRequest(stateDir: string, r: UpdateRequest): string {
  return writeAtomic(stateDir, REQUEST_FILE, JSON.stringify({ channel: r.channel, force: r.force, clearFailed: r.clearFailed }) + "\n");
}

const FORCE_FILE = "force-restart";
export const writeForceRestart = (stateDir: string, job: string): void => void writeAtomic(stateDir, FORCE_FILE, job);
export function takeForceRestart(stateDir: string, ownerUid?: number): string | undefined {
  const r = takeFile(path.join(stateDir, FORCE_FILE), ownerUid);
  return r.ok ? r.text : undefined;
}
const MAX_REQUEST_BYTES = 1024;

type Taken = { ok: true; text: string } | { ok: false; missing?: true; error: string };

function takeFile(file: string, ownerUid?: number): Taken {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, missing: true, error: "there is no request" };
    return { ok: false, error: "the request file cannot be opened (a link?)" };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, error: "the request is not a regular file" };
    if (st.size > MAX_REQUEST_BYTES) return { ok: false, error: "the request is too large" };
    if (ownerUid !== undefined && st.uid !== ownerUid) return { ok: false, error: "the request is not owned by the workerd user" };
    const buf = Buffer.alloc(MAX_REQUEST_BYTES + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return { ok: true, text: buf.subarray(0, n).toString("utf8") };
  } finally {
    closeSync(fd);
    try {
      unlinkSync(file); // consumed (or refused): never read twice
    } catch {
      /* gone */
    }
  }
}

/**
 * Root side: reads the request from a directory the workerd user can write. Opens without following a link and without blocking (a FIFO would hang
 * a plain open), requires a regular file of at most 1 KiB owned by `ownerUid` (when given), reads it, and UNLINKS it before anyone acts on it: a
 * replayed start finds no file and gets the plain defaults (no force, no clearFailed). Nothing from a refused file is echoed.
 * `missing` = no request file (a replay or a hand start); that is a plain run.
 */
export function takeUpdateRequest(stateDir: string, ownerUid?: number): { ok: true; request: UpdateRequest; missing: boolean } | { ok: false; error: string } {
  const taken = takeFile(path.join(stateDir, REQUEST_FILE), ownerUid);
  if (!taken.ok) {
    if (taken.missing) return { ok: true, request: { channel: "stable", force: false, clearFailed: false }, missing: true };
    return { ok: false, error: taken.error };
  }
  const r = parseUpdateRequest(taken.text);
  return r.ok ? { ...r, missing: false } : r;
}
