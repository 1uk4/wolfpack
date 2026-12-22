/**
 * Per-conversation composer settings the extension reads on every call (wolfd writes them when the operator flips the
 * thread's auto-ship toggle, and again at boot from its own registry):
 *   <den>/factory/conversations/<cid>/thread-settings.json  {autoShip}
 * A missing file means the defaults (auto-ship off, or the env policy); an unreadable one means off. Not a binding: what a thread works on is its focus.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const threadSettingsFile = (den: string, cid: number) => join(den, "factory", "conversations", String(cid), "thread-settings.json");

/**
 * The thread's stored auto-ship choice; undefined only when wolfd never wrote one (no file). A file that exists but cannot be read,
 * parsed or has no boolean counts as OFF: the caller asks rather than falling back to an env default.
 */
export function readThreadAutoShipSetting(den: string, cid: number): boolean | undefined {
  let raw: string;
  try {
    raw = readFileSync(threadSettingsFile(den, cid), "utf-8");
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "ENOENT" ? undefined : false;
  }
  try {
    const v = (JSON.parse(raw) as { autoShip?: unknown } | null)?.autoShip;
    return typeof v === "boolean" ? v : false;
  } catch {
    return false;
  }
}

export function readThreadAutoShip(den: string, cid: number): boolean {
  try {
    return (JSON.parse(readFileSync(threadSettingsFile(den, cid), "utf-8")) as { autoShip?: unknown } | null)?.autoShip === true;
  } catch {
    return false;
  }
}

export function writeThreadAutoShip(den: string, cid: number, autoShip: boolean): void {
  const file = threadSettingsFile(den, cid);
  mkdirSync(join(den, "factory", "conversations", String(cid)), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ autoShip }));
    renameSync(tmp, file);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
}
