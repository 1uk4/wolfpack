/** The graph service: what one read of the map is, and which event reads it again. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client";
import { events, keys, queries } from "./service.ts";

const kb = {
  nodes: [{ id: "dom:a", kind: "domain", label: "a", depth: 0 }],
  edges: [],
  layers: { archivedWork: false, denTopics: false },
  domain: null,
  domains: [],
  generated: "2026-01-01T00:00:00Z",
};
const read = (api: unknown) => (queries.map(api as never).queryFn as (c: unknown) => Promise<{ wolves: unknown[] }>)({ signal: new AbortController().signal });

describe("graph service", () => {
  it("a failed pack read leaves the map without wolves instead of failing it, and a failed KB read fails it", async () => {
    const out = await read({
      kb: { graph: async () => kb },
      graph: {
        get: async () => {
          throw new Error("pack down");
        },
      },
    });
    assert.deepEqual(out.wolves, []);
    await assert.rejects(
      read({
        kb: {
          graph: async () => {
            throw new Error("kb down");
          },
        },
        graph: { get: async () => null },
      }),
      /kb down/,
    );
  });

  it("a branch tree read is null only for not_found; any other failure is a query error", async () => {
    const run = (fail: Error | null) =>
      (
        queries.branches(
          {
            workspaces: {
              branches: async ({ path }: { path: { id: string } }) => {
                if (path.id === "gone") throw new V1ClientError("not_found", "no", undefined, undefined, 404);
                if (fail) throw fail;
                return { branches: [] };
              },
            },
          } as never,
          ["ws:gone", "ws:ok"],
        ).queryFn as (c: unknown) => Promise<unknown>
      )({ signal: new AbortController().signal });
    assert.deepEqual(await run(null), { "ws:gone": null, "ws:ok": [] });
    await assert.rejects(run(new V1ClientError("unauthenticated", "no", undefined, undefined, 401)), /no/);
    await assert.rejects(run(new Error("timeout")), /timeout/);
  });

  it("graph.changed reads the map again, and nothing is kept on the device", () => {
    assert.deepEqual(events.topics["graph.changed"]!.keys!({} as never), [keys.map()]);
    assert.equal(queries.map({} as never).meta, undefined);
  });
});
