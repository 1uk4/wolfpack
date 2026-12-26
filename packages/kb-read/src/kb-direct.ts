/**
 * Read-only KB routes for /direct/v1 (work-wolfpack-FAfg6yM): serve the local KB mirror (kb-sync.ts writes it) while the hub is down.
 * Only domains in `localDomains()` (the workspaces granted to this machine's wolves) are served; any other domain is 404, exactly like
 * a missing one. GET only: every other method on a kb path is refused by the caller (403). Backlinks are not computed offline.
 *   GET /v1/kb/domains            -> {items: [{name}]}
 *   GET /v1/kb/entries/:id?domain -> KbEntryDetail (frontmatter, body, wikilinks); domain may be omitted when the id is unique among local domains
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

export interface KbDirectOptions {
  mirrorDir: string;
  layout?: "flat" | "base";
  localDomains: () => string[];
}

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type KbDirectResult = { status: 200; body: unknown } | { status: 400 | 404 | 409; message: string };

/** A regular file (a directory named like an entry is not one: reading it would throw EISDIR). */
const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

export function readKbDirect(o: KbDirectOptions, pathname: string, query: URLSearchParams): KbDirectResult {
  const domains = [...new Set(o.localDomains())].filter((d) => SAFE.test(d));
  const dirOf = (d: string) => (o.layout === "base" ? join(o.mirrorDir, "domains", d) : join(o.mirrorDir, d));
  if (pathname === "/v1/kb/domains") return { status: 200, body: { items: domains.map((name) => ({ name })) } };
  const m = /^\/v1\/kb\/entries\/([^/]+)$/.exec(pathname);
  if (!m) return { status: 404, message: `no such kb path: ${pathname}` };
  let id: string;
  try {
    id = decodeURIComponent(m[1]!);
  } catch {
    return { status: 400, message: "malformed entry id" };
  }
  if (!SAFE.test(id)) return { status: 400, message: "malformed entry id" };
  const want = query.get("domain");
  const candidates = want === null ? domains : domains.filter((d) => d === want);
  const hits = candidates.filter((d) => isFile(join(dirOf(d), "entries", `${id}.md`)));
  if (hits.length === 0) return { status: 404, message: `unknown entry: ${id}` };
  if (hits.length > 1) return { status: 409, message: `entry ${id} exists in several local domains; pass ?domain=` };
  const domain = hits[0]!;
  const text = readFileSync(join(dirOf(domain), "entries", `${id}.md`), "utf8");
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  let frontmatter: Record<string, unknown> = {};
  if (fm) {
    try {
      const y = parseYaml(fm[1]!);
      if (y && typeof y === "object" && !Array.isArray(y)) frontmatter = y as Record<string, unknown>;
    } catch {
      /* unreadable frontmatter: serve the body alone */
    }
  }
  const body = fm ? fm[2]! : text;
  const targets = [...new Set([...body.matchAll(/\[\[([^\]|#]+)/g)].map((x) => x[1]!.trim()))];
  const wikilinks = targets.map((target) => ({ target, exists: SAFE.test(target) && isFile(join(dirOf(domain), "entries", `${target}.md`)) }));
  return {
    status: 200,
    body: { id, title: typeof frontmatter.title === "string" ? frontmatter.title : id, domain, frontmatter, body, wikilinks, backlinks: [] },
  };
}
