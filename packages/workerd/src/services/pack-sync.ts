/**
 * Pack sync (docs/design/restructure/03-pack.md §2): workerd fetches GET /v1/pack conditionally (If-None-Match with the ETag it holds,
 * decision 0015) and keeps the last body in a cache file. An unchanged revision (304) writes nothing and reports `unchanged`; a hub that
 * cannot be reached falls back to the cached copy (`offline`), so a down or all-local hub works the same.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PackFileSchema, type PackFile } from "@wolfpack/protocol";

export type PackSyncStatus = "changed" | "unchanged" | "offline";
export interface PackSyncResult {
  status: PackSyncStatus;
  /** Undefined only when nothing was ever fetched and the hub is unreachable. */
  pack: PackFile | undefined;
  etag: string | undefined;
}

export interface PackSyncOptions {
  hubUrl: string;
  token: string;
  /** Where the last body and its ETag are kept. */
  cacheFile: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  log?: (line: string) => void;
}

interface Cached {
  etag: string;
  pack: PackFile;
}

function readCache(file: string): Cached | undefined {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as { etag?: unknown; pack?: unknown };
    if (typeof j.etag !== "string") return undefined;
    return { etag: j.etag, pack: PackFileSchema.parse(j.pack) };
  } catch {
    return undefined;
  }
}

export interface PackSync {
  /** One conditional fetch. Never throws: a failure is `offline` with the cached pack. */
  sync(): Promise<PackSyncResult>;
  /** The cached pack without touching the network. */
  cached(): PackFile | undefined;
}

export function createPackSync(o: PackSyncOptions): PackSync {
  const doFetch = o.fetch ?? fetch;
  let held = readCache(o.cacheFile);
  return {
    cached: () => held?.pack,
    async sync() {
      try {
        const res = await doFetch(`${o.hubUrl.replace(/\/+$/, "")}/v1/pack`, {
          headers: { authorization: `Bearer ${o.token}`, ...(held ? { "if-none-match": held.etag } : {}) },
          signal: AbortSignal.timeout(o.timeoutMs ?? 5_000),
        });
        if (res.status === 304 && held) return { status: "unchanged", pack: held.pack, etag: held.etag };
        if (!res.ok) throw new Error(`GET /v1/pack answered ${res.status}`);
        const etag = res.headers.get("etag");
        if (!etag) throw new Error("GET /v1/pack sent no ETag");
        if (held && held.etag === etag) return { status: "unchanged", pack: held.pack, etag };
        const body = (await res.json()) as { pack?: unknown };
        const pack = PackFileSchema.parse(body.pack);
        mkdirSync(dirname(o.cacheFile), { recursive: true });
        const tmp = `${o.cacheFile}.tmp`;
        writeFileSync(tmp, JSON.stringify({ etag, pack }), { mode: 0o600 });
        renameSync(tmp, o.cacheFile);
        held = { etag, pack };
        return { status: "changed", pack, etag };
      } catch (e) {
        o.log?.(`[workerd] pack sync: ${e instanceof Error ? e.message : String(e)}; using the cached pack`);
        return { status: "offline", pack: held?.pack, etag: held?.etag };
      }
    },
  };
}
