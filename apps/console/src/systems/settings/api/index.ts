// Calls through the SDK client (shared/sdk). The `console.settings` pref is read, merged and written whole; F17b's `console.render-settings` is never touched here.
import type { BrowserClient } from "@wolfpack/client/browser";
import { PREF_KEYS } from "../../../shared/prefs/keys";
import { asSettings, emitSettingsSaved, type ConsoleSettings } from "../model/console-settings";

type Prefs = BrowserClient["prefs"];

export async function readConsoleSettings(prefs: Prefs): Promise<ConsoleSettings> {
  return asSettings((await prefs.read(PREF_KEYS.settings)).value);
}

// The pref has no etag, so If-Match is not available: every save runs after the previous one through this chain, so each reads, merges and writes
// the result of the one before it (two quick saves of different keys both survive). A failed save never blocks the next.
let chain: Promise<unknown> = Promise.resolve();
function serialised<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job, job);
  chain = run.catch(() => undefined);
  return run;
}

/** Reads the stored object fresh, replaces one key and writes it back, so other keys (and other tabs' changes) survive. Returns the saved object. */
export function saveSettingsKey(prefs: Prefs, key: string, value: unknown): Promise<ConsoleSettings> {
  return serialised(async () => {
    const current = await readConsoleSettings(prefs);
    const next = { ...current, [key]: value };
    await prefs.write(PREF_KEYS.settings, next);
    emitSettingsSaved(next);
    return next;
  });
}

/** Changes some fields of the appearance record; the rest of the record stays. A null value unsets that field. */
export function saveAppearance(prefs: Prefs, patch: Record<string, unknown>): Promise<ConsoleSettings> {
  return serialised(async () => {
    const current = await readConsoleSettings(prefs);
    const appearance = { ...(current.appearance as Record<string, unknown> | undefined), ...patch };
    for (const k of Object.keys(appearance)) if (appearance[k] === null) delete appearance[k];
    const next = { ...current, appearance };
    await prefs.write(PREF_KEYS.settings, next);
    emitSettingsSaved(next);
    return next;
  });
}
