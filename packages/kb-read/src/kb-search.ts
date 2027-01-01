/**
 * POST /v1/kb/search: the hub KB search (design 09 §8). It reuses `matchKb`'s embeddings and cache (Ollama per hub config; text scoring when no
 * embedder answers), so the only model call is embedding the query. The caller's reach is decided by the server (`readable`): a worker only
 * searches the workspaces its host subscribes to. With `includeRetired` the retired/ folder is searched too; its hits carry `status: "retired"` (design 09 §11).
 */
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { KbSearchBody, KbSearchResponse } from "@wolfpack/protocol";
import { scoreKb, type EmbeddingCache, type OllamaConfig } from "./kb-match.js";

/** `body.limit` is already validated (1..50, default 5). `readable`: undefined = every workspace. The caller has checked `body.workspace` against its reach. */
export async function searchKb(
  roots: Pick<KbRoots, "kbBase">,
  body: KbSearchBody & { limit: number },
  ollama: OllamaConfig,
  readable: Set<string> | undefined,
  cache: EmbeddingCache,
): Promise<KbSearchResponse> {
  const r = await scoreKb(
    roots,
    [{ title: body.query, body: body.query, ...(body.workspace ? { domain: body.workspace } : {}) }],
    ollama,
    readable,
    cache,
    body.limit,
    body.includeRetired === true,
    body.excludeAnchored ? (doc) => !doc.anchored : undefined,
  );
  return {
    source: "hub",
    hits: (r.results[0]?.matches ?? []).map((m) => ({
      id: m.id,
      workspace: m.domain,
      title: m.title,
      summary: m.doc.summary,
      score: m.score,
      ...(m.doc.retired ? { status: "retired" as const } : {}),
    })),
  };
}
