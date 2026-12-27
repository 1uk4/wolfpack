/** The kb events hubd puts on the bus parse as typed events and map to v1 kb types (work-wolfpack-oaAwox1; docs/architecture/knowledge.md Events). */
import { describe, expect, it } from "vitest";
import { HubEventSchema, LinkKbChangedSchema, V1_EVENT_TYPES } from "@wolfpack/protocol";
import { legacyEventView } from "../events/events.js";

// One literal per emit site: server.ts emitKbChanged (kb commits), curator.ts sweep_* (curator ticks), link.ts kb.changed (revision push to wolves).
const at = { id: 1, at: "2026-12-01T10:00:00.000Z" };
const SITES: [unknown, string][] = [
  [{ ...at, type: "kb.changed", entryIds: ["kb-alpha-aaaaaaa"], domain: "alpha" }, "kb.committed"],
  [{ ...at, type: "sweep_started", pending: 2 }, "kb.curated"],
  [{ ...at, type: "sweep_progress", from: "wolf-a", denTopicId: "t1", startedAt: 1_764_583_200_000, route: "merge" }, "kb.curated"],
  [{ ...at, type: "sweep_item", from: "wolf-a", denTopicId: "t1", outcome: "create", entryId: "kb-alpha-aaaaaaa", domain: "alpha" }, "kb.curated"],
  [{ ...at, type: "sweep_finished", processed: 1, created: 1, merged: 0, rejected: 0, parked: 0, remaining: 1, durationMs: 40 }, "kb.curated"],
];

describe("kb events on the hub bus", () => {
  it.each(SITES)("%j parses and is filtered as %s", (payload, v1) => {
    const parsed = HubEventSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    expect(parsed.success && legacyEventView(parsed.data)?.type).toBe(v1);
    expect(V1_EVENT_TYPES as string[]).toContain(v1);
  });

  it("rejects a kb.changed without entry ids and a sweep_item with an unknown outcome", () => {
    expect(HubEventSchema.safeParse({ ...at, type: "kb.changed", domain: "alpha" }).success).toBe(false);
    expect(HubEventSchema.safeParse({ ...at, type: "sweep_item", from: "w", denTopicId: "t", outcome: "lost" }).success).toBe(false);
  });

  it("the link's kb.changed frame carries domain, revision and epoch", () => {
    expect(LinkKbChangedSchema.safeParse({ t: "kb.changed", domain: "alpha", rev: 3, epoch: "e1" }).success).toBe(true);
    expect(LinkKbChangedSchema.safeParse({ t: "kb.changed", domain: "alpha", rev: -1, epoch: "e1" }).success).toBe(false);
  });
});
