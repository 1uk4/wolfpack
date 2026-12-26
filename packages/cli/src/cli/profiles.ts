/**
 * CLI profiles: ~/.wolfpack/cli.yaml, `{default?, profiles: {<name>: {hub, workspace?}}}` (07 §2).
 * No secrets live here; tokens are in tokens.ts. `local` is implicit (loopback hub on 3142, decisions/0005).
 * The old ~/.wolfpack/config.yaml is not read or migrated.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { CliError } from "./errors.js";
import { writeFileAtomic } from "./fs-safe.js";

export const LOCAL_PROFILE = "local";
const LOCAL_HUB = "http://127.0.0.1:3142";

export interface Profile {
  hub: string;
  workspace?: string;
}
interface CliFile {
  default?: string;
  profiles: Record<string, Profile>;
}
export interface ResolvedProfile {
  /** Undefined when `--hub` was given: the hub is then the token key. */
  name: string | undefined;
  hub: string;
  workspace: string | undefined;
}

export const defaultHome = (): string => os.homedir();
const fileOf = (home: string): string => path.join(home, ".wolfpack", "cli.yaml");

function loadProfiles(home: string): CliFile {
  let raw: unknown;
  try {
    raw = yamlParse(fs.readFileSync(fileOf(home), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { profiles: {} };
    throw new CliError("failed", `cannot read ${fileOf(home)}: ${(e as Error).message}`);
  }
  const doc = (raw && typeof raw === "object" ? raw : {}) as { default?: unknown; profiles?: unknown };
  const profiles: Record<string, Profile> = {};
  for (const [name, v] of Object.entries((doc.profiles && typeof doc.profiles === "object" ? doc.profiles : {}) as Record<string, unknown>)) {
    const p = v as { hub?: unknown; workspace?: unknown } | null;
    if (p && typeof p.hub === "string") profiles[name] = { hub: p.hub, ...(typeof p.workspace === "string" ? { workspace: p.workspace } : {}) };
  }
  return { ...(typeof doc.default === "string" ? { default: doc.default } : {}), profiles };
}

function write(home: string, file: CliFile): void {
  const out: CliFile = { ...(file.default ? { default: file.default } : {}), profiles: file.profiles };
  fs.mkdirSync(path.dirname(fileOf(home)), { recursive: true });
  writeFileAtomic(fileOf(home), yamlStringify(out), 0o644);
}

export function saveProfile(home: string, name: string, p: Profile): void {
  const f = loadProfiles(home);
  f.profiles[name] = { hub: p.hub, ...(p.workspace ? { workspace: p.workspace } : {}) };
  write(home, f);
}

export function setDefaultProfile(home: string, name: string): void {
  const f = loadProfiles(home);
  if (name !== LOCAL_PROFILE && !f.profiles[name]) throw new CliError("not_found", `unknown profile "${name}"`);
  f.default = name;
  write(home, f);
}

export function removeProfile(home: string, name: string): void {
  const f = loadProfiles(home);
  if (!f.profiles[name]) throw new CliError("not_found", name === LOCAL_PROFILE ? "local is implicit and has nothing to remove" : `unknown profile "${name}"`);
  delete f.profiles[name];
  if (f.default === name) delete f.default;
  write(home, f);
}

/** Every profile a user can name: the saved ones plus the implicit local. */
export function listProfiles(home: string): Array<{ name: string; hub: string; workspace?: string; default: boolean }> {
  const f = loadProfiles(home);
  const all: Record<string, Profile> = { [LOCAL_PROFILE]: { hub: LOCAL_HUB }, ...f.profiles };
  const def = f.default ?? LOCAL_PROFILE;
  return Object.entries(all).map(([name, p]) => ({ name, ...p, default: name === def }));
}

/** True when cli.yaml names a default profile. */
export const hasDefaultProfile = (home: string): boolean => loadProfiles(home).default !== undefined;

/** `--hub` beats `--profile` beats the default beats local. */
export function resolveProfile(home: string, opts: { hub?: string; profile?: string }): ResolvedProfile {
  const f = loadProfiles(home);
  const lookup = (name: string): Profile | undefined => f.profiles[name] ?? (name === LOCAL_PROFILE ? { hub: LOCAL_HUB } : undefined);
  if (opts.hub) return { name: undefined, hub: opts.hub, workspace: opts.profile ? lookup(opts.profile)?.workspace : undefined };
  const name = opts.profile ?? f.default ?? LOCAL_PROFILE;
  const p = lookup(name);
  if (!p) throw new CliError("not_found", `unknown profile "${name}" (wolfpack profile ls)`);
  return { name, hub: p.hub, workspace: p.workspace };
}
