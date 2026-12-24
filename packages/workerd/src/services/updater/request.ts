/**
 * The update request a root-host workerd leaves for the root oneshot (deploy/update/updater-root.mjs). workerd cannot restart hubd or wolfd, so it
 * writes this file in its own state dir and starts `wolfpack-update@run.service` (polkit). The oneshot PARSES it, never executes it, and rejects
 * anything but exactly these fields: the bundle URL and sha come from the manifest, never from the request.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
  if (extra.length) return { ok: false, error: `unknown field ${JSON.stringify(extra[0]!.slice(0, 20))}` };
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
export const readUpdateRequest = (stateDir: string) => {
  try {
    return parseUpdateRequest(readFileSync(path.join(stateDir, REQUEST_FILE), "utf8"));
  } catch {
    return { ok: false as const, error: "there is no update request" };
  }
};
