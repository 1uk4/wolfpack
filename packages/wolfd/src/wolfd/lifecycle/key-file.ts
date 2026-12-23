/**
 * The local key file of a pack started by `wolfpack up` (an env-style `KEY=value` file, `<home>/.env`).
 * Small and wolfd-local on purpose: workerd's key-store has a sealed-key protocol around the same idea, and wolfd may not import workerd.
 * Dir 0700, atomic temp+rename at 0600, other lines kept, last assignment wins. Never log or return a value.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { keys } from "../adapters/keys.js";

/** Environment variable a key slot is stored under, derived from the PROVIDERS table (`<SLOT>_API_KEY`); undefined for an unknown slot. */
export const slotEnv = (slot: string): string | undefined =>
  keys().providerForSlot(slot) ? `${slot.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY` : undefined;

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

/** The value of `name` in the file (the last assignment wins), or undefined. */
export function readKeyFile(file: string, name: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  let value: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const m = ASSIGN.exec(line);
    if (m && m[1] === name) value = m[2];
  }
  return value || undefined;
}

/** Set (`value`) or remove (`undefined`) `name`; every other line stays. Returns false when there was nothing to remove. */
export function writeKeyFile(file: string, name: string, value: string | undefined): boolean {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const had = lines.some((l) => ASSIGN.exec(l)?.[1] === name);
  const kept = lines.filter((l) => ASSIGN.exec(l)?.[1] !== name);
  if (value !== undefined) kept.push(`${name}=${value}`);
  const tmp = `${file}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  try {
    writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "", {
      mode: 0o600,
      flag: "wx",
    });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return had;
}
