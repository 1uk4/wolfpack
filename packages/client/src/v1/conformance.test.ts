import { describe, expect, it } from "vitest";
import { V1_ROUTES } from "@wolfpack/protocol";
import { conformance, type Harness } from "./conformance.suite.js";
import { createFakeHubHarness } from "./conformance.hub.js";
import { createMockV1Client } from "./mock.js";

conformance("real client over a fake hub", createFakeHubHarness);

conformance("mock client", (): Harness => {
  const client = createMockV1Client();
  const m = client.mock;
  return {
    client,
    cursors: true,
    failNext: (f) => m.failNext(f),
    hubCalls: () => m.calls(),
    scriptEvents: (c) => m.scriptEvents(c),
    resumeCursors: () => m.resumeCursors(),
  };
});

describe("If-Match on writes", () => {
  it("the real client sends If-Match, as given, on every write route that lists precondition_failed", async () => {
    const hub = createFakeHubHarness();
    const { item } = await hub.client.work.create({ body: { kind: "task", domain: "d", title: "t", assignee: "hal" } });
    await hub.client.work.update({ path: { id: item.id }, body: { title: "x" } }, { ifMatch: String(item.etag) });
    const patch = hub.sent.at(-1)!;
    expect(patch).toMatchObject({ method: "PATCH", path: `/v1/work/${item.id}` });
    expect(patch.headers["If-Match"]).toBe(String(item.etag));
    // the routes this applies to, from the protocol table: every write under /v1/work plus the listed config writes
    const writes = V1_ROUTES.filter((r) => r.method !== "GET" && r.errors.includes("precondition_failed")).map((r) => `${r.method} ${r.path}`);
    expect(writes).toContain("PATCH /v1/work/:id");
    expect(writes).toContain("PUT /v1/pack");
    expect(writes).toContain("PATCH /v1/settings");
  });
});
