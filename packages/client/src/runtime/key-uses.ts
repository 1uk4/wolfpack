/**
 * The "Use for" ticks per provider key, in a sidecar JSON `{ "<providerId>": { "<capability>": false } }` next to the key file.
 * Node-only. Dir 0700, file 0600, atomic temp+rename. Readers call `readKeyUses` per use, so a change applies live. Never holds a key.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CAPABILITIES, PROVIDERS, usesOf, type UsesByProvider } from "./providers.js";

/** `<dir of the key file>/keys.uses.json`. */
export function keyUsesFileFor(keyFile: string): string {
  return `${dirname(keyFile)}/keys.uses.json`;
}

/** A missing or unreadable file is `{}` (everything on). Unknown providers and capabilities are dropped. */
export function readKeyUses(file: string | undefined): UsesByProvider {
  if (!file) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
  const out: UsesByProvider = {};
  if (raw && typeof raw === "object")
    for (const p of PROVIDERS) {
      const u = usesOf(raw as UsesByProvider, p.id);
      if (CAPABILITIES.some((c) => u[c] !== undefined)) out[p.id] = u;
    }
  return out;
}

export function writeKeyUses(file: string, uses: UsesByProvider): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const clean: UsesByProvider = {};
  for (const p of PROVIDERS) {
    const u = usesOf(uses, p.id);
    if (CAPABILITIES.some((c) => u[c] !== undefined)) clean[p.id] = u;
  }
  const tmp = `${file}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  try {
    writeFileSync(tmp, JSON.stringify(clean) + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
