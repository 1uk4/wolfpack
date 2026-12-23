/** The activity service: history load outcomes by hub answer (the v1 page shape: items and next). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { queries } from "./service.ts";

const fail = (status: number) => Object.assign(new Error(`http ${status}`), { status });
const apiOf = (history: (a: unknown) => Promise<unknown>) => ({ activity: { history } }) as unknown as Parameters<typeof queries.history>[0];
const loadHistory = (history: (a: unknown) => Promise<unknown>, query: Record<string, string>) =>
  queries.history(apiOf(history), query).queryFn({ signal: new AbortController().signal } as never);

describe("loadHistory", () => {
  it("passes the query to activity.history and returns the page", async () => {
    const seen: unknown[] = [];
    const out = await loadHistory(async (a) => (seen.push(a), { items: [{ id: "a" }], next: "c2" }), { verb: "shipped", cursor: "c1" });
    assert.deepEqual((seen[0] as { query: unknown }).query, { verb: "shipped", cursor: "c1" });
    assert.deepEqual(out, { kind: "page", rows: [{ id: "a" }], nextCursor: "c2" });
    assert.deepEqual(await loadHistory(async () => ({ items: [], next: null }), {}), { kind: "page", rows: [] });
  });
  it("a 403 or 404 is an empty list, a 401 is the signed-out path, anything else throws", async () => {
    assert.deepEqual(
      await loadHistory(async () => {
        throw fail(403);
      }, {}),
      { kind: "empty" },
    );
    assert.deepEqual(
      await loadHistory(async () => {
        throw fail(404);
      }, {}),
      { kind: "empty" },
    );
    assert.deepEqual(
      await loadHistory(async () => {
        throw fail(401);
      }, {}),
      { kind: "signed-out" },
    );
    await assert.rejects(
      loadHistory(async () => {
        throw fail(500);
      }, {}),
      /http 500/,
    );
  });
});
