import { describe, expect, it } from "vitest";
import { z } from "zod";
import { collectionEtag, ifNoneMatchHits, pageSchema, PageQuerySchema } from "./pagination.js";

describe("page query", () => {
  it("defaults to 100, coerces strings and rejects over 500", () => {
    expect(PageQuerySchema.parse({})).toEqual({ limit: 100 });
    expect(PageQuerySchema.parse({ limit: "500", cursor: "c1" })).toEqual({ limit: 500, cursor: "c1" });
    expect(PageQuerySchema.safeParse({ limit: "501" }).success).toBe(false);
    expect(PageQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    for (const bad of ["1e2", " 5 ", "", "5.0", "0x10"]) expect(PageQuerySchema.safeParse({ limit: bad }).success, bad).toBe(false);
    expect(PageQuerySchema.safeParse({ offset: 1 }).success).toBe(false);
  });

  it("builds a strict {items, next} schema", () => {
    const s = pageSchema(z.object({ id: z.string() }).strict());
    expect(s.safeParse({ items: [{ id: "a" }], next: null }).success).toBe(true);
    expect(s.safeParse({ items: [{ id: "a" }] }).success).toBe(false);
    expect(s.safeParse({ items: [], next: null, extra: 1 }).success).toBe(false);
  });
});

describe("collection etag", () => {
  it("is stable across key order and moves with items or next", () => {
    const a = collectionEtag({ items: [{ x: 1, y: 2 }], next: null });
    expect(collectionEtag({ items: [{ y: 2, x: 1 }], next: null })).toBe(a);
    expect(collectionEtag({ items: [{ x: 1, y: 3 }], next: null })).not.toBe(a);
    expect(collectionEtag({ items: [{ x: 1, y: 2 }], next: "c2" })).not.toBe(a);
    expect(a).toMatch(/^"[0-9a-f]{16}"$/);
  });

  it("decides 304 from If-None-Match", () => {
    const e = '"abc"';
    expect(ifNoneMatchHits('"abc"', e)).toBe(true);
    expect(ifNoneMatchHits('"zzz", W/"abc"', e)).toBe(true);
    expect(ifNoneMatchHits("*", e)).toBe(true);
    expect(ifNoneMatchHits("abc", e)).toBe(true); // the old proxy accepted an unquoted tag
    expect(ifNoneMatchHits('"other"', e)).toBe(false);
    expect(ifNoneMatchHits(undefined, e)).toBe(false);
  });
});
