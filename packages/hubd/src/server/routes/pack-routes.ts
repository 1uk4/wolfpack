/**
 * /v1/pack, /v1/machines, /v1/wolves: the hub's only pack writers (docs/architecture/decisions/0015-pack-etag-and-cwd.md).
 *
 * Every write goes through `registry.mutatePack` (one queue, one read, one validated atomic write, exactly one revision bump).
 * The ETag of the pack is `<epoch>.<revision>`; the epoch lives in `<dataDir>/pack/epoch` and is NOT part of an export, so
 * an imported hub starts a new one. A write needs `If-Match`: missing is 428 `precondition_required`, stale is 412 `precondition_failed` with
 * `details.etag` (hubd answers 409 until F18, contract.md).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { formatEtag, ifMatchHolds, parseIfMatch, type PackFile } from "@wolfpack/protocol";
import { HubError } from "../errors.js";
import { modelCatalog } from "../../adapters/model-catalog.js";
import { packFile } from "../../ports/layout.js";
import { parsePack } from "../../ports/pack-file.js";
import type { LiveState } from "../../services/registry/live-state.js";
import type { Registry } from "../../services/registry/registry.js";

const epochs = new Map<string, string>();
function withMemoryOn(fields: Record<string, unknown>, domain: string | undefined): Record<string, unknown> {
  const roles = isObject(fields.roles) ? Object.keys(fields.roles) : [];
  const runtime = fields.runtime ?? {};
  if (!roles.length || !isObject(runtime)) return fields;
  const memory = runtime.memory ?? {};
  if (!isObject(memory)) return fields;
  const untagged = domain && roles.length > 1 ? { defaultDomain: domain } : {};
  return { ...fields, runtime: { ...runtime, memory: { live: true, ...untagged, ...memory } } };
}

/** An import replaces the pack: drop the cached epoch and any file so the next read mints a fresh one (old ETags never match the imported pack). */
export function forgetPackEpoch(dataDir: string): void {
  const file = join(dirname(packFile(dataDir)), "epoch");
  epochs.delete(file);
  rmSync(file, { force: true });
}

/** The pack epoch: 8 hex chars beside pack.yaml, created on first use. An import into a fresh data dir has no file, so it gets a new one. */
function packEpoch(dataDir: string): string {
  const file = join(dirname(packFile(dataDir)), "epoch");
  const known = epochs.get(file);
  if (known) return known;
  let epoch: string;
  try {
    epoch = readFileSync(file, "utf8").trim();
    if (!/^[0-9a-f]{8}$/.test(epoch)) throw new Error("bad epoch");
  } catch {
    epoch = randomBytes(4).toString("hex");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, epoch + "\n");
  }
  epochs.set(file, epoch);
  return epoch;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Keys that would reach Object.prototype: a patch carrying one at any depth is refused (400), and every lookup here uses own properties only. */
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * RFC 7396 JSON merge patch: objects merge key by key, `null` deletes a key, anything else (arrays included) replaces. Pure.
 * Throws invalid_request for a `__proto__`, `constructor` or `prototype` key anywhere in the patch.
 */
function applyMergePatch(target: unknown, patch: unknown): unknown {
  if (Array.isArray(patch)) {
    for (const v of patch) applyMergePatch(undefined, v); // keys inside array members are checked too
    return patch;
  }
  if (!isObject(patch)) return patch;
  const out: Record<string, unknown> = Object.create(null);
  if (isObject(target)) for (const [k, v] of Object.entries(target)) out[k] = v;
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k)) throw new HubError("invalid_request", `patch key "${k}" is not allowed`);
    if (v === null) delete out[k];
    else out[k] = applyMergePatch(Object.hasOwn(out, k) ? out[k] : undefined, v);
  }
  return { ...out };
}

export interface PackReply<T = unknown> {
  status: number;
  etag: string;
  body: T;
}

export interface PackRoutes {
  etagOf(revision: number): string;
  listMachines(): Promise<PackReply<{ revision: number; etag: string; machines: unknown[] }>>;
  getMachine(name: string): Promise<PackReply<{ revision: number; etag: string; machine: unknown }>>;
  createMachine(body: unknown, ifMatch: string | undefined): Promise<PackReply<{ revision: number; etag: string; machine: unknown }>>;
  patchMachine(name: string, patch: unknown, ifMatch: string | undefined): Promise<PackReply<{ revision: number; etag: string; machine: unknown }>>;
  deleteMachine(name: string, ifMatch: string | undefined): Promise<PackReply<{ revision: number; etag: string; deleted: string }>>;
  getWolf(name: string): Promise<PackReply<{ revision: number; etag: string; wolf: unknown }>>;
  createWolf(body: unknown, ifMatch: string | undefined): Promise<PackReply<{ revision: number; etag: string; wolf: unknown }>>;
  patchWolf(name: string, patch: unknown, ifMatch: string | undefined): Promise<PackReply<{ revision: number; etag: string; wolf: unknown }>>;
  deleteWolf(name: string, ifMatch: string | undefined): Promise<PackReply<{ revision: number; etag: string; deleted: string }>>;
  retireWolf(
    name: string,
    body: unknown,
    ifMatch: string | undefined,
    by?: string,
  ): Promise<PackReply<{ revision: number; etag: string; wolf: unknown; reassigned: string[]; released: string[] }>>;
  get(): Promise<PackReply<{ revision: number; etag: string; pack: PackFile }>>;
  put(pack: unknown, ifMatch: string | undefined): Promise<PackReply<{ revision: number; etag: string; pack: PackFile }>>;
  patch(patch: unknown, ifMatch: string | undefined): Promise<PackReply<{ revision: number; etag: string; pack: PackFile }>>;
}

const MACHINE_FIELDS = new Set(["roles", "channel", "address", "notes"]);
/** A wolf or workspace name (the pack schema's rule); the wolf name is also a directory name on the machine. */
const WOLF_NAME = /^[a-z0-9][a-z0-9-]*$/;
/** A machine id: the host id its link and machine token name (same rule the link hello applies). */
const MACHINE_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/i;
/** A machine-local path has no place in the shared pack: it belongs in the machine's local.yaml (F12; until then the hub keeps it in a sidecar the new routes do not expose). */
const LOCAL_ONLY = ["cwd", "workspace"];
export const noLocal = (o: Record<string, unknown>) => {
  for (const k of LOCAL_ONLY)
    if (k in o) throw new HubError("invalid_request", `"${k}" is machine-local: set it in that machine's local.yaml, not in the pack`);
};

/**
 * A wolf's model picks must be real catalog models: the memory model is an Anthropic model, a tier's model belongs to its provider.
 * A provider the catalog does not list is not checked (the catalog is the built-in list, not every provider a wolf may use).
 * `null` clears a pick. `existingProvider(tier)` is the provider already in the pack, used when the patch names only a model.
 */
function checkWolfModels(patch: Record<string, unknown>, existingProvider: (tier: string) => string | undefined): void {
  const models = modelCatalog().models;
  const memory = isObject(patch.runtime) && isObject(patch.runtime.memory) ? patch.runtime.memory.model : undefined;
  if (typeof memory === "string" && !models.some((m) => m.provider === "anthropic" && m.id === memory)) {
    throw new HubError("invalid_request", `memory model ${memory} is not an Anthropic model in the catalog (GET /v1/models)`, {
      field: "runtime.memory.model",
    });
  }
  if (!isObject(patch.tiers)) return;
  for (const [tier, ref] of Object.entries(patch.tiers)) {
    if (!isObject(ref) || typeof ref.model !== "string") continue;
    const named = typeof ref.provider === "string" ? ref.provider : existingProvider(tier);
    if (named === undefined) continue;
    const provider = named;
    if (models.some((m) => m.provider === provider) && !models.some((m) => m.provider === provider && m.id === ref.model)) {
      throw new HubError("invalid_request", `model ${ref.model} is not a ${named} model in the catalog (GET /v1/models)`, { field: `tiers.${tier}.model` });
    }
  }
}

export function createPackRoutes(registry: Registry, dataDir: string, live: LiveState): PackRoutes {
  const etagOf = (revision: number) => formatEtag(packEpoch(dataDir), revision);
  /** The If-Match precondition, run inside the pack queue against the pack on disk. */
  const check = (ifMatch: string | undefined) => (cur: PackFile) => {
    if (ifMatch === undefined) throw new HubError("precondition_required", "send If-Match with the pack's ETag (GET /v1/pack) to write it");
    const current = etagOf(cur.revision);
    const want = parseIfMatch(ifMatch);
    if (want && ifMatchHolds(want, { epoch: packEpoch(dataDir), revision: cur.revision })) return;
    throw new HubError("precondition_failed", `the pack changed since it was read (etag ${current})`, { etag: current });
  };
  /** The precondition of a create: as `check`, except on a hub with no pack yet (revision 0, nothing written), where there is no ETag to send. */
  const checkCreate = (ifMatch: string | undefined) => (cur: PackFile) => {
    if (cur.revision === 0 && ifMatch === undefined) return;
    check(ifMatch)(cur);
  };
  const reply = (status: number, pack: PackFile) => ({
    status,
    etag: etagOf(pack.revision),
    body: { revision: pack.revision, etag: etagOf(pack.revision), pack },
  });
  const wolfView = (pack: PackFile, name: string) => {
    const w = pack.wolves[name]!;
    return { name, ...w, state: live.wolfState(w.machine, name) };
  };
  const machineView = (name: string, m: PackFile["machines"][string]) => ({ name, ...m, link: live.machineLink(name) });
  const wrap = <T extends object>(status: number, pack: PackFile, extra: T) => ({
    status,
    etag: etagOf(pack.revision),
    body: { revision: pack.revision, etag: etagOf(pack.revision), ...extra },
  });
  const readNow = async (): Promise<PackFile> => {
    const pack = await registry.readPack();
    if (!pack) throw new HubError("not_found", "this hub has no pack yet");
    return pack;
  };
  /** Merge `patch` into one entry of a record of the pack and write it: the one path for machine and wolf patches. */
  const patchEntry = async (section: "machines" | "wolves", name: string, patch: unknown, ifMatch: string | undefined) => {
    if (!isObject(patch)) throw new HubError("invalid_request", "body must be an object");
    return registry.mutatePack(
      (cur) => {
        if (!Object.hasOwn(cur[section], name)) throw new HubError("not_found", `${section === "machines" ? "machine" : "wolf"} ${name} not found`);
        return { next: parsePack({ ...cur, [section]: { ...cur[section], [name]: applyMergePatch(cur[section][name], patch) } }, "pack"), out: undefined };
      },
      { check: check(ifMatch) },
    );
  };
  return {
    etagOf,
    async listMachines() {
      const pack = await readNow();
      return wrap(200, pack, { machines: Object.entries(pack.machines).map(([n, m]) => machineView(n, m)) });
    },
    async getMachine(name) {
      const pack = await readNow();
      if (!Object.hasOwn(pack.machines, name)) throw new HubError("not_found", `machine ${name} not found`);
      return wrap(200, pack, { machine: machineView(name, pack.machines[name]!) });
    },
    async createMachine(body, ifMatch) {
      if (!isObject(body)) throw new HubError("invalid_request", "body must be an object");
      const { name, ...fields } = body;
      if (typeof name !== "string" || !MACHINE_NAME.test(name) || FORBIDDEN_KEYS.has(name))
        throw new HubError("invalid_request", "name must be a machine id (letters, digits, dot, underscore, hyphen; 1-63 chars)");
      for (const k of Object.keys(fields))
        if (!MACHINE_FIELDS.has(k)) throw new HubError("invalid_request", `machine field "${k}" is not known (roles, channel, address, notes)`);
      const { pack } = await registry.mutatePack(
        (cur) => {
          if (Object.hasOwn(cur.machines, name)) throw new HubError("conflict", `machine ${name} exists`);
          return { next: parsePack({ ...cur, machines: { ...cur.machines, [name]: { roles: ["worker"], ...fields } } }, "pack"), out: undefined };
        },
        { check: checkCreate(ifMatch), bootstrap: true },
      );
      return wrap(201, pack, { machine: machineView(name, pack.machines[name]!) });
    },
    async deleteMachine(name, ifMatch) {
      const { pack } = await registry.mutatePack(
        (cur) => {
          if (!Object.hasOwn(cur.machines, name)) throw new HubError("not_found", `machine ${name} not found`);
          const on = Object.entries(cur.wolves)
            .filter(([, w]) => w.machine === name)
            .map(([n]) => n);
          if (on.length) throw new HubError("conflict", `machine ${name} still has wolves: ${on.join(", ")}`);
          const { [name]: _gone, ...rest } = cur.machines;
          return { next: { ...cur, machines: rest }, out: undefined };
        },
        { check: check(ifMatch) },
      );
      return wrap(200, pack, { deleted: name });
    },
    async patchMachine(name, patch, ifMatch) {
      if (isObject(patch)) {
        for (const k of Object.keys(patch))
          if (!MACHINE_FIELDS.has(k)) throw new HubError("invalid_request", `machine field "${k}" cannot be patched (roles, channel, address, notes)`);
        // the one explicit refusal for the machine keys that must stay (the pack schema would reset them to their default, not refuse)
        for (const k of ["roles", "channel"]) if (patch[k] === null) throw new HubError("invalid_request", `machine ${k} is required and cannot be deleted`);
      }
      const { pack } = await patchEntry("machines", name, patch, ifMatch);
      return wrap(200, pack, { machine: machineView(name, pack.machines[name]!) });
    },
    async getWolf(name) {
      const pack = await readNow();
      if (!Object.hasOwn(pack.wolves, name)) throw new HubError("not_found", `wolf ${name} not found`);
      return wrap(200, pack, { wolf: wolfView(pack, name) });
    },
    async createWolf(body, ifMatch) {
      if (!isObject(body)) throw new HubError("invalid_request", "body must be an object");
      noLocal(body);
      const { name, domain, model, ...fields } = body;
      if (typeof name !== "string") throw new HubError("invalid_request", "name is required");
      if (!WOLF_NAME.test(name)) throw new HubError("invalid_request", "name must be lower-case letters, digits and hyphens", { field: "name" });
      // Convenience for `wolf add --domain --model` and the console's New wolf form: a domain is a contributor role on an existing pack workspace, a
      // model is the main tier on the Anthropic provider (the only one the api transport a new wolf gets carries a key for) and a catalog model.
      if (domain !== undefined && (typeof domain !== "string" || !WOLF_NAME.test(domain)))
        throw new HubError("invalid_request", "domain must be a workspace name", { field: "domain" });
      if (model !== undefined) {
        if (typeof model !== "string" || !modelCatalog().models.some((m) => m.provider === "anthropic" && m.id === model))
          throw new HubError("invalid_request", `model ${String(model)} is not an Anthropic model in the catalog (GET /v1/models)`, { field: "model" });
        fields.tiers = { ...(isObject(fields.tiers) ? fields.tiers : {}), main: { provider: "anthropic", model } };
      }
      if (FORBIDDEN_KEYS.has(name)) throw new HubError("invalid_request", `"${name}" is not a usable wolf name`);
      if (fields.machine !== undefined && typeof fields.machine !== "string") throw new HubError("invalid_request", "machine must be a string");
      if ("status" in fields) throw new HubError("invalid_request", "status cannot be set on create (new wolves are active; use retire)");
      const { pack } = await registry.mutatePack(
        (cur) => {
          if (Object.hasOwn(cur.wolves, name)) throw new HubError("conflict", `wolf ${name} exists`);
          if (domain !== undefined) {
            if (!Object.hasOwn(cur.workspaces ?? {}, domain as string))
              throw new HubError("invalid_request", `domain ${String(domain)} is not a workspace of this pack`, { field: "domain" });
            fields.roles = { ...(isObject(fields.roles) ? fields.roles : {}), [domain as string]: "contributor" };
          }
          const wolf = withMemoryOn(fields, domain as string | undefined);
          return { next: parsePack({ ...cur, wolves: { ...cur.wolves, [name]: wolf } }, "pack"), out: undefined };
        },
        { check: checkCreate(ifMatch), bootstrap: true },
      );
      return wrap(201, pack, { wolf: wolfView(pack, name) });
    },
    async patchWolf(name, patch, ifMatch) {
      if (isObject(patch)) {
        noLocal(patch);
        for (const k of ["status", "name"])
          if (k in patch) throw new HubError("invalid_request", `"${k}" cannot be patched here${k === "status" ? " (use POST /v1/wolves/:name/retire)" : ""}`);
        const current = (await registry.readPack())?.wolves[name]?.tiers as Record<string, { provider?: string } | undefined> | undefined;
        checkWolfModels(patch, (tier) => current?.[tier]?.provider);
      }
      const { pack } = await patchEntry("wolves", name, patch, ifMatch);
      return wrap(200, pack, { wolf: wolfView(pack, name) });
    },
    async deleteWolf(name, ifMatch) {
      const { pack } = await registry.mutatePack(
        (cur) => {
          if (!Object.hasOwn(cur.wolves, name)) throw new HubError("not_found", `wolf ${name} not found`);
          const w = cur.wolves[name]!;
          if (w.status !== "retired") throw new HubError("conflict", `wolf ${name} is active; retire it first`);
          const held = registry.heldItems(name);
          if (held.length) throw new HubError("conflict", `wolf ${name} still holds ${held.length} item(s)`);
          const { [name]: _gone, ...rest } = cur.wolves;
          return { next: { ...cur, wolves: rest }, out: undefined };
        },
        { check: check(ifMatch) },
      );
      return wrap(200, pack, { deleted: name });
    },
    async retireWolf(name, body, ifMatch, by) {
      if (body !== undefined && body !== null && !isObject(body)) throw new HubError("invalid_request", "body must be an object");
      const to = isObject(body) ? body.reassignTo : undefined;
      if (to !== undefined && typeof to !== "string") throw new HubError("invalid_request", "reassignTo must be a string");
      const r = await registry.retireWolf(name, { to, ...(by ? { by } : {}), check: check(ifMatch) });
      return wrap(200, r.pack, { wolf: wolfView(r.pack, name), reassigned: r.reassigned, released: r.released });
    },
    async get() {
      const pack = await registry.readPack();
      if (!pack) throw new HubError("not_found", "this hub has no pack yet");
      return reply(200, pack);
    },
    async put(pack, ifMatch) {
      if (!isObject(pack)) throw new HubError("invalid_request", "pack must be an object");
      const { pack: written } = await registry.mutatePack(
        (cur) => {
          if ("revision" in pack && pack.revision !== cur.revision)
            throw new HubError("invalid_request", "revision in the body differs from the current one (the hub bumps it; send If-Match to guard the write)");
          return { next: parsePack({ ...pack, revision: cur.revision }, "pack"), out: undefined };
        },
        { check: check(ifMatch) },
      );
      return reply(200, written);
    },
    async patch(patch, ifMatch) {
      if (!isObject(patch)) throw new HubError("invalid_request", "patch must be an object");
      if ("revision" in patch) throw new HubError("invalid_request", "revision is not patchable (the hub bumps it)");
      const { pack: written } = await registry.mutatePack(
        (cur) => {
          // the same model check as PATCH /v1/wolves/:name, for every wolf the patch touches (before anything is written)
          if (isObject(patch.wolves)) {
            for (const [name, wp] of Object.entries(patch.wolves)) {
              if (!isObject(wp)) continue;
              const tiers = cur.wolves[name]?.tiers as Record<string, { provider?: string } | undefined> | undefined;
              try {
                checkWolfModels(wp, (tier) => tiers?.[tier]?.provider);
              } catch (e) {
                if (e instanceof HubError) throw new HubError(e.code, `wolf ${name}: ${e.message}`, { wolf: name, ...e.details });
                throw e;
              }
            }
          }
          return { next: parsePack(applyMergePatch(cur, patch), "pack"), out: undefined };
        },
        { check: check(ifMatch) },
      );
      return reply(200, written);
    },
  };
}
