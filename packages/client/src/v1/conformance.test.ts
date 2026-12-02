import { describe, expect, it } from "vitest";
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

describe("real client over the fake hub: what only the wire shows", () => {
  const WORK = { kind: "task", domain: "d", title: "t", assignee: "ranger" } as const;

  it("a retry after a failed write carries the same Idempotency-Key on the wire, and a legacy {code,message} error is typed", async () => {
    const hub = createFakeHubHarness();
    hub.failNext({ code: "machine_offline" });
    const err = (await hub.client.work.create({ body: WORK }).catch((e: unknown) => e)) as { idempotencyKey?: string; code: string };
    expect(err.code).toBe("machine_offline");
    await hub.client.work.create({ body: WORK }, { idempotencyKey: err.idempotencyKey! });
    const posts = hub.sent.filter((r) => r.method === "POST" && r.path === "/v1/work");
    expect(posts).toHaveLength(2);
    expect(posts[0]!.headers["Idempotency-Key"]).toBe(err.idempotencyKey);
    expect(posts[1]!.headers["Idempotency-Key"]).toBe(err.idempotencyKey);
  });

  it("events.stream retries a transient failure, and a consumer that stops early leaves no open connection", async () => {
    const hub = createFakeHubHarness();
    hub.failNext({ code: "machine_offline" });
    hub.scriptEvents([{ frames: [{ id: "b:1", event: { type: "work.changed", id: 1, at: "t", itemId: "i", event: "e" } }] }]);
    for await (const _ of hub.client.events.stream()) break;
    expect(hub.sent.filter((r) => r.path === "/v1/events")).toHaveLength(2);
    expect(hub.openStreams()).toBe(0);
  });
});

