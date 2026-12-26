/**
 * Per-conversation composer settings the extension reads on every call (wolfd writes them when the operator flips the
 * thread's autonomy setting, and again at boot from its own registry):
 *   <den>/factory/conversations/<cid>/thread-settings.json  {autonomy, autoShip}
 * A missing file means the defaults (env policy, else ask); an unreadable or corrupt one means ask. Not a binding: what a thread works on is its focus.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autonomyOfLegacyAutoShip } from "@wolfpack/protocol";

const threadSettingsFile = (den: string, cid: number) => join(den, "factory", "conversations", String(cid), "thread-settings.json");

type Autonomy = "ask" | "auto-ship" | "hands-off";

/** The thread's autonomy level. Reads `autonomy`, else the old `autoShip` boolean (true = auto-ship); missing or unreadable = ask. */
export function readThreadAutonomy(den: string, cid: number): Autonomy {
  try {
    const raw = JSON.parse(readFileSync(threadSettingsFile(den, cid), "utf-8")) as { autonomy?: unknown; autoShip?: unknown } | null;
    if (raw?.autonomy === "ask" || raw?.autonomy === "auto-ship" || raw?.autonomy === "hands-off") return raw.autonomy;
    return autonomyOfLegacyAutoShip(raw?.autoShip);
  } catch {
    return "ask";
  }
}

/**
 * The thread's stored auto-ship choice, derived from its autonomy; undefined only when wolfd never wrote one (no file).
 * A file that exists but cannot be read or parsed counts as ask (false): the caller asks rather than using an env default.
 */
export function readThreadAutoShipSetting(den: string, cid: number): boolean | undefined {
  try {
    readFileSync(threadSettingsFile(den, cid), "utf-8");
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "ENOENT" ? undefined : false;
  }
  return readThreadAutoShip(den, cid);
}

/** task_done ships without the owner card at every level except ask. */
export function readThreadAutoShip(den: string, cid: number): boolean {
  return readThreadAutonomy(den, cid) !== "ask";
}

export function writeThreadAutonomy(den: string, cid: number, autonomy: Autonomy): void {
  const file = threadSettingsFile(den, cid);
  mkdirSync(join(den, "factory", "conversations", String(cid)), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ autonomy, autoShip: autonomy !== "ask" }));
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* already gone */
    }
    throw err;
  }
}
