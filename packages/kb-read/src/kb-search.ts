/**
 * POST /v1/kb/search: the hub KB search (design 09 §8). It reuses `matchKb`'s embeddings and cache (Ollama per hub config; text scoring when no
 * embedder answers), so the only model call is embedding the query. The caller's reach is decided by the server (`readable`): a worker only
 * searches the workspaces its host subscribes to. With `includeRetired` the retired/ folder is searched too; its hits carry `status: "retired"` (design 09 §11).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { KbSearchBody, KbSearchResponse } from "@wolfpack/protocol";
import { matchKb, type EmbeddingCache, type OllamaConfig } from "./kb-match.js";

/** An entry whose frontmatter has `anchor:` is an initiative page. */
function isAnchored(roots: Pick<KbRoots, "kbBase">, workspace: string, id: string): boolean {
  try {
    const md = readFileSync(join(roots.kbBase, "domains", workspace, isRetired(roots, workspace, id) ? "retired" : "entries", `${id}.md`), "utf8");
    return /^---\n[\s\S]*?^anchor:/m.test(md.slice(0, md.indexOf("\n---", 4) + 4));
  } catch {
    return false;
  }
}

/** True when the id has a retired/ file and no live entry (a live entry wins). */
function isRetired(roots: Pick<KbRoots, "kbBase">, workspace: string, id: string): boolean {
  const d = join(roots.kbBase, "domains", workspace);
  return !existsSync(join(d, "entries", `${id}.md`)) && existsSync(join(d, "retired", `${id}.md`));
}

/** The `summary:` of an entry's frontmatter (else the first 200 characters of its body). */
function summaryOf(roots: Pick<KbRoots, "kbBase">, workspace: string, id: string): string {
  try {
    const raw = readFileSync(join(roots.kbBase, "domains", workspace, isRetired(roots, workspace, id) ? "retired" : "entries", `${id}.md`), "utf8");
    const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
    const s = fm && /^summary:\s*(.+)$/m.exec(fm[1]!);
    if (s) return s[1]!.trim().replace(/^["']|["']$/g, "");
    return (fm ? raw.slice(fm[0].length) : raw).trim().replace(/\s+/g, " ").slice(0, 200);
  } catch {
    return "";
  }
}

/** `body.limit` is already validated (1..50, default 5). `readable`: undefined = every workspace. The caller has checked `body.workspace` against its reach. */
export async function searchKb(
  roots: Pick<KbRoots, "kbBase">,
  body: KbSearchBody & { limit: number },
  ollama: OllamaConfig,
  readable: Set<string> | undefined,
  cache: EmbeddingCache,
): Promise<KbSearchResponse> {
  // With excludeAnchored, over-fetch so dropping anchored pages still leaves `limit` hits.
  const r = await matchKb(
    roots,
    [{ title: body.query, body: body.query, ...(body.workspace ? { domain: body.workspace } : {}) }],
    ollama,
    readable,
    cache,
    body.excludeAnchored ? Number.MAX_SAFE_INTEGER : body.limit,
    body.includeRetired === true,
  );
  const all = r.results[0]?.matches ?? [];
  const matches = (body.excludeAnchored ? all.filter((m) => !isAnchored(roots, m.domain, m.id)) : all).slice(0, body.limit);
  return {
    source: "hub",
    hits: matches.map((m) => ({
      id: m.id,
      workspace: m.domain,
      title: m.title,
      summary: summaryOf(roots, m.domain, m.id),
      score: m.score,
      ...(body.includeRetired && isRetired(roots, m.domain, m.id) ? { status: "retired" as const } : {}),
    })),
  };
}
