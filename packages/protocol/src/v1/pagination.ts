/**
 * /v1 pagination and collection ETags (design 06 §1 "Pagination" and "ETag"). Pure and browser-safe (no node:crypto).
 * Separate from `../paging.ts`, which pages a thread transcript by message id.
 */
import { z } from "zod";

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;

/** Query of every list route. Query-string values arrive as strings, so `limit` is parsed from plain digits only ("1e2" and " 5 " are rejected). Over the maximum is an error, not a clamp. */
export const PageQuerySchema = z
  .object({
    limit: z
      .preprocess((v) => (typeof v === "string" ? (/^\d+$/.test(v) ? Number(v) : Number.NaN) : v), z.number().int().min(1).max(MAX_LIMIT))
      .default(DEFAULT_LIMIT),
    cursor: z.string().min(1).optional(),
  })
  .strict();
export type PageQuery = z.infer<typeof PageQuerySchema>;

/** `{items, next}`: `next` is the cursor for the following page, null on the last page. */
export function pageSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({ items: z.array(item), next: z.string().nullable() }).strict();
}
export type PageOf<T> = { items: T[]; next: string | null };

/** JSON with object keys sorted, so equal values serialize equally. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
  const o = v as Record<string, unknown>;
  return (
    "{" +
    Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + stableStringify(o[k]))
      .join(",") +
    "}"
  );
}

/** FNV-1a 64-bit over the UTF-8 bytes, 16 hex chars. A change detector, not a security hash. */
function fnv64(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(s)) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

/** Collection ETag: a quoted hash of the serialized page, `next` included, so a changed cursor moves it. */
export function collectionEtag(page: PageOf<unknown>): string {
  return `"${fnv64(stableStringify({ items: page.items, next: page.next }))}"`;
}

/**
 * Does `If-None-Match` match `etag`? True means answer 304. Handles `*`, a comma list and the weak `W/` prefix
 * (weak comparison, as RFC 9110 requires for If-None-Match).
 */
export function ifNoneMatchHits(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  const strip = (t: string) =>
    t
      .trim()
      .replace(/^W\//, "")
      .replace(/^"(.*)"$/, "$1"); // quoted or not: the old proxy took a bare tag too
  const want = strip(etag);
  return header.split(",").some((t) => {
    const s = strip(t);
    return s === "*" || s === want;
  });
}
