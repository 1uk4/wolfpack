/**
 * POST /v1/kb/search (F8-6): the KB search and the `nearest` hint Memory's distill uses (design 09 §8).
 * The hub ranks with vectors (same embeddings as /v1/kb/match); a wolf or the SDK that cannot reach the hub falls back to the mirror's
 * lexical search, which returns the same hit shape with `source: "mirror"`. The fallback rule lives here so every caller shares it.
 */
import { z } from "zod";

export const KB_SEARCH_PATH = "/v1/kb/search";
export const KB_SEARCH_DEFAULT_LIMIT = 5;
export const KB_SEARCH_MAX_LIMIT = 50;

export const KbSearchBodySchema = z.object({
  query: z.string().min(1).max(8000),
  /** One KB store (workspace); absent = every store the caller may read. */
  workspace: z.string().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(KB_SEARCH_MAX_LIMIT).default(KB_SEARCH_DEFAULT_LIMIT),
  /** Also search retired entries (retired/ folder); their hits carry `status: "retired"`. Default false. */
  includeRetired: z.boolean().optional(),
  /** Leave out anchored (initiative) pages. Default false: plain search returns them; `nearest` sets it. */
  excludeAnchored: z.boolean().optional(),
});
export type KbSearchBody = z.input<typeof KbSearchBodySchema>;

export const KbSearchHitSchema = z.object({
  id: z.string(),
  workspace: z.string(),
  title: z.string(),
  summary: z.string(),
  score: z.number(),
  /** Only present (as "retired") on a retired entry's hit; a live hit has no status. */ status: z.literal("retired").optional(),
});
export type KbSearchHit = z.infer<typeof KbSearchHitSchema>;
export const KbSearchResponseSchema = z.object({ hits: z.array(KbSearchHitSchema), source: z.literal("hub") });
export type KbSearchResponse = z.infer<typeof KbSearchResponseSchema>;
/** What a caller gets: `hub` hits are vector ranked, `mirror` hits are the offline lexical fallback (the two may rank differently). */
export interface KbSearchResult {
  hits: KbSearchHit[];
  source: "hub" | "mirror";
}

/**
 * True when the hub could not be reached: no HTTP answer (connection refused, DNS, reset), a timeout, or a 5xx/gateway answer.
 * A 4xx (403 not allowed, 400 bad request, 401, 429) is an answer: it is NOT a reason to fall back, it is thrown to the caller.
 */
export function kbHubUnreachable(e: unknown): boolean {
  const x = e as { status?: unknown; code?: unknown; name?: unknown } | null;
  if (typeof x?.status === "number") return x.status >= 500;
  if (x?.code === "timeout" || x?.name === "TimeoutError" || x?.name === "AbortError") return true;
  if (x?.name === "V1ClientError") return false; // a typed error without a status (invalid_local, bad_response, unavailable): not a network failure
  return true; // a raw fetch failure (TypeError "fetch failed", ECONNREFUSED, ...)
}

/** Hub first; on `kbHubUnreachable` the mirror. The one place the fallback rule is applied. */
export async function kbSearchHubFirst(hub: () => Promise<KbSearchResponse>, mirror: () => KbSearchHit[]): Promise<KbSearchResult> {
  try {
    const r = await hub();
    return { hits: r.hits, source: "hub" };
  } catch (e) {
    if (!kbHubUnreachable(e)) throw e;
    return { hits: mirror(), source: "mirror" };
  }
}
