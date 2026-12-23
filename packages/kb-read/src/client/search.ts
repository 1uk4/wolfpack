/**
 * kbSearch — the wolf-side KB search (`nearest` is this same call). Hub first (`POST /v1/kb/search`, vector ranked); when the hub cannot be
 * reached the mirror's lexical search answers with the same hit shape and `source: "mirror"` (design 09 §8). The fallback rule is
 * `kbHubUnreachable` in @wolfpack/protocol (no answer, timeout or 5xx fall back; a 4xx answer is thrown), shared with the SDK.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { KB_SEARCH_DEFAULT_LIMIT, KB_SEARCH_PATH, KbSearchResponseSchema, kbSearchHubFirst, type KbSearchHit, type KbSearchResult } from "@wolfpack/protocol";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { nearestEntries } from "./nearest.js";

export interface KbHubTarget {
  baseUrl: string;
  /** Per-device bearer token. */
  token?: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** Ms to wait for the hub before falling back. Default 5000. */
  timeoutMs?: number;
}

export interface KbSearchRequest {
  query: string;
  /** One KB store; absent = every store in the mirror (the hub applies the caller's reach). */
  workspace?: string;
  limit?: number;
  /** Leave out anchored (initiative) pages, hub or mirror. Default false. */
  excludeAnchored?: boolean;
  /** Also search retired entries (the mirror's RETIRED.md); their hits carry `status: "retired"`. Default false. */
  includeRetired?: boolean;
}

/** An answer the hub gave and the caller must see (4xx): carries the HTTP status. */
class KbSearchHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "KbSearchHttpError";
  }
}

/** One hit per id: a live hit beats a retired one with the same id (a crash can leave both files). */
function liveWins(hits: KbSearchHit[]): KbSearchHit[] {
  const live = new Set(hits.filter((h) => h.status !== "retired").map((h) => h.id));
  return hits.filter((h) => h.status !== "retired" || !live.has(h.id));
}

/** The mirror's lexical search (TF-IDF over INDEX.md; anchored entries are left out), in the hub's hit shape. */
export function mirrorSearch(roots: KbRoots, req: KbSearchRequest): KbSearchHit[] {
  const limit = req.limit ?? KB_SEARCH_DEFAULT_LIMIT;
  let workspaces: string[];
  if (req.workspace) workspaces = [req.workspace];
  else {
    try {
      workspaces = readdirSync(join(roots.kbBase, "domains"));
    } catch {
      return [];
    }
  }
  return workspaces
    .flatMap((w) =>
      liveWins([
        ...nearestEntries(roots, w, req.query, limit, !req.excludeAnchored).map((e): KbSearchHit => ({
          id: e.id,
          workspace: w,
          title: e.title,
          summary: e.summary,
          score: e.score,
        })),
        ...(req.includeRetired
          ? nearestEntries(roots, w, req.query, limit, !req.excludeAnchored, "RETIRED.md").map((e): KbSearchHit => ({
              id: e.id,
              workspace: w,
              title: e.title,
              summary: e.summary,
              score: e.score,
              status: "retired",
            }))
          : []),
      ]),
    )
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit);
}

async function hubSearch(hub: KbHubTarget, req: KbSearchRequest) {
  const f = hub.fetch ?? fetch;
  const res = await f(`${hub.baseUrl.replace(/\/+$/, "")}${KB_SEARCH_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(hub.token ? { Authorization: `Bearer ${hub.token}` } : {}) },
    body: JSON.stringify({
      query: req.query,
      ...(req.workspace ? { workspace: req.workspace } : {}),
      ...(req.limit ? { limit: req.limit } : {}),
      ...(req.excludeAnchored ? { excludeAnchored: true } : {}),
      ...(req.includeRetired ? { includeRetired: true } : {}),
    }),
    signal: AbortSignal.timeout(hub.timeoutMs ?? 5000),
  });
  const data: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const e = (data ?? {}) as { code?: string; message?: string };
    throw new KbSearchHttpError(res.status, e.message ?? `hub answered ${res.status}`, e.code);
  }
  const parsed = KbSearchResponseSchema.safeParse(data);
  if (!parsed.success) throw new Error("hub answered a malformed kb search response"); // no status: treated as unreachable
  return parsed.data;
}

/** Hub first, mirror on an unreachable hub. With no hub target the mirror answers alone. */
export async function kbSearch(roots: KbRoots, hub: KbHubTarget | undefined, req: KbSearchRequest): Promise<KbSearchResult> {
  const mirror = () => mirrorSearch(roots, req);
  if (!hub) return { hits: mirror(), source: "mirror" };
  return kbSearchHubFirst(() => hubSearch(hub, req), mirror);
}
