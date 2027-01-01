/**
 * The pack's `models:` on a joined machine (work-wolfpack-ZGWxUy5). wolfd and the CLI read the pack models from the machine's
 * `~/.wolfpack/config.yaml`; the hub pack is the shared source. On each pack revision workerd copies the hub pack's `models:` into
 * that file, but only over a block it wrote itself (or no block): a block someone edited by hand is kept and logged. When the pack has
 * no `models:` and the file has none either (a fresh join), it seeds the starter tiers on the API-key transport, also marked as its own,
 * so the pack's block replaces them as soon as it has one.
 * What workerd last wrote is remembered as a hash in `<stateDir>/pack-models.json`.
 */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveModelTable, STARTER_PACK_MODELS, TIERS, type ModelTable, type PackModels, type WolfModels } from "@wolfpack/engine";
import type { PackFile } from "@wolfpack/protocol";
import { parseDocument } from "yaml";

type PackTiers = PackFile["wolves"][string]["tiers"];

export type PackModelsSync = "no-pack-models" | "seeded" | "unchanged" | "written" | "kept-hand-written" | "unreadable";

/** A machine is fresh for seeding only when it generates wolf.yaml AND had no wolf on disk at workerd start (computed once; a later wolf never re-enables it). */
export function isFreshMachine(o: { generateWolfYaml: boolean; wolvesAtStart: number }): boolean {
  return o.generateWolfYaml && o.wolvesAtStart === 0;
}

/** The starter tiers a fresh joined machine gets: API keys only (Launch E), local and VPS alike. */
const JOINED_STARTER_MODELS: PackModels = { ...STARTER_PACK_MODELS, transport: { local: "api", vps: "api" } };

const hash = (v: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(v ?? null))
    .digest("hex");

/** A pack `models:` block that counts: present and not empty (`{}` is absent). */
function nonEmptyModels(m: unknown): PackModels | undefined {
  return m && typeof m === "object" && Object.keys(m).length > 0 ? (m as PackModels) : undefined;
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** Write through a symlink's target, keep an existing file's mode (0600 for a new file), leave no tmp file behind on failure. */
export function writeAtomic(file: string, text: string): void {
  let target = file;
  let mode = 0o600;
  try {
    target = realpathSync(file);
    mode = statSync(target).mode & 0o777;
  } catch {
    // new file
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Copy `pack.models` into `configFile`'s `models:` block. Other keys and comments of the file are kept. With no pack models it seeds the
 * starter tiers only when `fresh` (a fresh joined machine); a machine with existing wolves is left alone. The marker lists the hashes
 * workerd owns (the new block and the one it replaces), written BEFORE the config, so a crash between the two writes never leaves the block
 * looking hand-written.
 */
export function syncPackModels(o: { pack: PackFile; configFile: string; stateDir: string; fresh?: boolean; log?: (line: string) => void }): PackModelsSync {
  const marker = join(o.stateDir, "pack-models.json");
  const text = readText(o.configFile) ?? "";
  const doc = parseDocument(text);
  if (doc.errors.length > 0) {
    o.log?.(`[workerd] ${o.configFile}: not valid YAML (${doc.errors[0]?.message}); models: not synced`);
    return "unreadable";
  }
  const cur = doc.get("models", false);
  const current = cur && typeof cur === "object" && "toJSON" in cur ? (cur as { toJSON(): unknown }).toJSON() : cur;
  const fromPack = nonEmptyModels(o.pack.models);
  if (!fromPack && (current !== undefined || !o.fresh)) return "no-pack-models";
  const want = fromPack ?? JOINED_STARTER_MODELS;
  // equal to the want: nothing to write, and the marker is not touched (a hand-written block that equals the pack's stays hand-written)
  if (hash(current) === hash(want)) return "unchanged";
  let owned: string[] = [];
  try {
    const m = JSON.parse(readFileSync(marker, "utf8")) as { hashes?: string[] };
    owned = Array.isArray(m.hashes) ? m.hashes : [];
  } catch {
    owned = [];
  }
  if (current !== undefined && !owned.includes(hash(current))) {
    o.log?.(`[workerd] ${o.configFile}: models: was edited by hand; the pack's models: were not copied over it`);
    return "kept-hand-written";
  }
  writeAtomic(marker, JSON.stringify({ hashes: [hash(want), ...(current !== undefined ? [hash(current)] : [])] }) + "\n");
  doc.set("models", want);
  writeAtomic(o.configFile, doc.toString());
  o.log?.(
    `[workerd] ${o.configFile}: models: ${fromPack ? "copied from the pack" : "seeded with the starter tiers (API keys); the pack's models: replace them once it has some"}`,
  );
  return fromPack ? "written" : "seeded";
}

/**
 * The resolved model table a NEW wolf on this machine starts with (its models.json): API-key transport (Launch E), the wolf's own pack
 * `tiers:` first, then the hub pack's `models:`, else the machine's config.yaml, else the starter tiers. wolfd's loader takes it as is.
 */
export function provisionModelTable(pack: PackFile, machineModels: PackModels | undefined, tiers?: PackTiers): ModelTable {
  const models = nonEmptyModels(pack.models) ?? nonEmptyModels(machineModels) ?? STARTER_PACK_MODELS;
  return resolveModelTable({ pack: models, wolf: { transport: "api", models: tiers as WolfModels["models"] }, location: "local" });
}

export function repickModelTiers(file: string, pack: PackFile, applied: PackTiers, name: string, machineModels: PackModels | undefined): void {
  const tiers = pack.wolves[name]?.tiers;
  const changed = TIERS.filter((t) => hash(tiers?.[t]) !== hash(applied?.[t]));
  const text = changed.length ? readText(file) : undefined;
  if (text === undefined) return;
  const table = JSON.parse(text) as ModelTable;
  if (table.transport !== "api") return;
  const fresh = provisionModelTable(pack, machineModels, tiers);
  for (const t of changed) table.tiers[t] = fresh.tiers[t];
  writeAtomic(file, JSON.stringify(table, null, 2) + "\n");
}
