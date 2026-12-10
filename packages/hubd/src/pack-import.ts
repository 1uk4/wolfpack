/**
 * One-shot importer: builds `<dataDir>/pack/pack.yaml` from `<dataDir>/registry/registry.json`.
 *
 * The rule that makes a rerun safe: a pack file that exists is never touched ("exists"). The pack is created exclusively
 * (a synced temp file is hard-linked into place; where links are unsupported, it is opened with `wx`), so concurrent imports
 * have one winner. registry.json is never modified or deleted. Called by `hubd cutover` and, until 1.0.0 (F18-12), once by hubd at startup when there is no pack.yaml (registry.ts).
 * Fields registry.json has no source for take defaults: no signing key, devices, keys, plugins, channels or models; no librarian role.
 * The registry's subscriptions mirror each wolf's `domains`, so they are not read separately: every domain a wolf lists becomes
 * a `contributor` role.
 */
import { randomBytes } from "node:crypto";
import { access, link, mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { RegistryFileSchema, type PackFile } from "@wolfpack/protocol";
import { HubError } from "./errors.js";
import { packFile, registryFile } from "./layout.js";
import { parsePack, serializePack } from "./pack-file.js";

/** The caller names the pack: there is no silent default for who owns it. */
export interface PackImportOptions {
  packId: string;
  name: string;
  owner: string;
}

export type PackImportResult =
  | {
      status: "imported";
      file: string;
      machines: number;
      wolves: number;
      workspaces: number;
      /** Per-wolf cwd from the old registry: machine-local, so not in the pack. For local.yaml. */
      localCwd: Record<string, string>;
      /** Wolves whose registry host is not in `hosts`: imported with a bare machine entry for that host. */
      danglingHosts: Record<string, string>;
    }
  | { status: "exists" | "nothing" };

const bad = (m: string) => new HubError("invalid_request", m);
const strip = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Create `target` with `text` synced to disk, failing with EEXIST when it exists. Returns false when another writer won. */
async function createExclusive(target: string, text: string): Promise<boolean> {
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fh = await open(tmp, "wx");
    try {
      await fh.writeFile(text);
      await fh.sync();
    } finally {
      await fh.close();
    }
    try {
      await link(tmp, target);
      return true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return false;
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "ENOSYS") throw e;
    }
    // No hard links on this filesystem: create the target itself, still exclusively.
    try {
      const fh = await open(target, "wx");
      try {
        await fh.writeFile(text);
        await fh.sync();
      } finally {
        await fh.close();
      }
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export async function importRegistryToPack(dataDir: string, opts: PackImportOptions): Promise<PackImportResult> {
  const target = packFile(dataDir);
  if (await access(target).then(() => true, () => false)) return { status: "exists" };
  let text: string;
  try {
    text = await readFile(registryFile(dataDir), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { status: "nothing" };
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw bad(`registry.json is not valid JSON: ${(e as Error).message}`);
  }
  const r = RegistryFileSchema.safeParse(json);
  if (!r.success) throw bad(`registry.json invalid: ${r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  const reg = r.data;

  const machines: PackFile["machines"] = {};
  for (const h of reg.hosts) machines[h.name] = strip({ roles: ["worker"], channel: "stable" as const, address: h.address, notes: h.notes });
  const wolves: Record<string, unknown> = {};
  const localCwd: Record<string, string> = {};
  const danglingHosts: Record<string, string> = {};
  for (const w of reg.wolves) {
    if (w.host !== undefined && !(w.host in machines)) {
      // The link is kept: a bare machine entry, like the registry's ensureHost. Still reported so the owner can look.
      danglingHosts[w.name] = w.host;
      machines[w.host] = { roles: ["worker"], channel: "stable" };
    }
    wolves[w.name] = strip({
      machine: w.host,
      status: w.status,
      tools: w.tools.length ? w.tools : undefined,
      tiers: w.tiers,
      roles: w.domains.length ? Object.fromEntries(w.domains.map((d) => [d, "contributor"])) : undefined,
    });
    if (w.workspace) localCwd[w.name] = w.workspace;
  }
  const workspaces = Object.fromEntries(reg.domains.map((d) => [d.name, strip({ label: d.label, description: d.description, color: d.color, created: d.created })]));

  const pack = parsePack({
    version: 1,
    revision: 1,
    pack: { id: opts.packId, name: opts.name, owner: opts.owner },
    machines,
    wolves,
    ...(reg.domains.length ? { workspaces } : {}),
  });

  await mkdir(dirname(target), { recursive: true });
  if (!(await createExclusive(target, serializePack(pack)))) return { status: "exists" };
  return { status: "imported", file: target, machines: Object.keys(machines).length, wolves: reg.wolves.length, workspaces: reg.domains.length, localCwd, danglingHosts };
}
