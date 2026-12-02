/**
 * /v1/pack, /v1/machines, /v1/wolves: the hub's only pack writers (docs/architecture/decisions/0004-pack-etag-and-cwd.md).
 *
 * Every write goes through `registry.mutatePack` (one queue, one read, one validated atomic write, exactly one revision bump, domains.yaml
 * regenerated). The ETag of the pack is `<epoch>.<revision>`; the epoch lives in `<dataDir>/pack/epoch` and is NOT part of an export, so
 * an imported hub starts a new one. A write needs `If-Match`: missing is 428 `precondition_required`, stale is 409 `conflict` with
 * `details.etag` (hubd answers 409 until F18, contract.md).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { formatEtag, ifMatchHolds, parseIfMatch, type PackFile } from "@wolfpack/protocol";
import { HubError } from "./errors.js";
import { packFile } from "./layout.js";
import { parsePack } from "./pack-file.js";
import type { Registry } from "./registry.js";

const epochs = new Map<string, string>();
/** An import replaces the pack: drop the cached epoch and any file so the next read mints a fresh one (old ETags never match the imported pack). */
export function forgetPackEpoch(dataDir: string): void {
  const file = join(dirname(packFile(dataDir)), "epoch");
  epochs.delete(file);
  rmSync(file, { force: true });
}

/** The pack epoch: 8 hex chars beside pack.yaml, created on first use. An import into a fresh data dir has no file, so it gets a new one. */
export function packEpoch(dataDir: string): string {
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

/** RFC 7396 JSON merge patch: objects merge key by key, `null` deletes a key, anything else (arrays included) replaces. Pure. */
export function applyMergePatch(target: unknown, patch: unknown): unknown {
  if (!isObject(patch)) return patch;
  const out: Record<string, unknown> = isObject(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = applyMergePatch(out[k], v);
  }
  return out;
}

export interface PackReply<T = unknown> {
  status: number;
  etag: string;
  body: T;
}

export interface PackRoutes {
  etagOf(revision: number): string;
  get(): Promise<PackReply<{ revision: number; pack: PackFile }>>;
  put(pack: unknown, ifMatch: string | undefined): Promise<PackReply<{ revision: number; pack: PackFile }>>;
  patch(patch: unknown, ifMatch: string | undefined): Promise<PackReply<{ revision: number; pack: PackFile }>>;
}

export function createPackRoutes(registry: Registry, dataDir: string): PackRoutes {
  const etagOf = (revision: number) => formatEtag(packEpoch(dataDir), revision);
  /** The If-Match precondition, run inside the pack queue against the pack on disk. */
  const check = (ifMatch: string | undefined) => (cur: PackFile) => {
    if (ifMatch === undefined) throw new HubError("precondition_required", "send If-Match with the pack's ETag (GET /v1/pack) to write it");
    const current = etagOf(cur.revision);
    const want = parseIfMatch(ifMatch);
    if (want && ifMatchHolds(want, { epoch: packEpoch(dataDir), revision: cur.revision })) return;
    throw new HubError("conflict", `the pack changed since it was read (etag ${current})`, { etag: current });
  };
  const reply = (status: number, pack: PackFile) => ({ status, etag: etagOf(pack.revision), body: { revision: pack.revision, pack } });
  return {
    etagOf,
    async get() {
      const pack = await registry.readPack();
      if (!pack) throw new HubError("not_found", "this hub has no pack yet");
      return reply(200, pack);
    },
    async put(pack, ifMatch) {
      if (!isObject(pack)) throw new HubError("invalid_request", "pack must be an object");
      const { pack: written } = await registry.mutatePack((cur) => ({ next: parsePack({ ...pack, revision: cur.revision }, "pack"), out: undefined }), { check: check(ifMatch) });
      return reply(200, written);
    },
    async patch(patch, ifMatch) {
      if (!isObject(patch)) throw new HubError("invalid_request", "patch must be an object");
      if ("revision" in patch) throw new HubError("invalid_request", "revision is not patchable (the hub bumps it)");
      const { pack: written } = await registry.mutatePack((cur) => ({ next: parsePack(applyMergePatch(cur, patch), "pack"), out: undefined }), { check: check(ifMatch) });
      return reply(200, written);
    },
  };
}
