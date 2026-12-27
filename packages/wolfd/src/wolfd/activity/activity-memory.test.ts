import { describe, expect, it, vi } from "vitest";
import type { MemoryEvent } from "@wolfpack/protocol";
import { memoryActivityListener, startMemoryObserveBeat } from "./activity-memory.js";
import type { ActivityDraft } from "./activity-publisher.js";

const base = { wolf: "w", timestamp: "2026-11-27T00:00:00.000Z", domain: "personal" };
const obs = { ...base, type: "observation_captured", count: 1, summary: "s", target: { kind: "den" } } as MemoryEvent;
const topic = (id: string, n: number) =>
  ({ ...base, type: "topic_consolidated", topicId: id, observationCount: n, change: "create", target: { kind: "den", topicId: id } }) as MemoryEvent;
const contrib = { ...base, type: "contribution_emitted", contributionId: "c-1", lane: "inbox/w", target: { kind: "den", topicId: "tp1" } } as MemoryEvent;

function rig(extra: { emit?: (d: ActivityDraft) => void; poolTokens?: () => Promise<number> } = {}) {
  const sent: ActivityDraft[] = [];
  let t = 1_000_000;
  const l = memoryActivityListener(
    { emit: extra.emit ?? ((d) => void sent.push(d)) },
    { wolf: "w", poolTokens: extra.poolTokens ?? (async () => 1234), capacity: 20000, now: () => t },
  );
  return { sent, l, advance: (ms: number) => (t += ms) };
}

describe("memory-observe beat", () => {
  it("reports the pool size and capacity at once and again every period, so a quiet wolf still has a bar", async () => {
    vi.useFakeTimers();
    try {
      const sent: ActivityDraft[] = [];
      const stop = startMemoryObserveBeat({ emit: (d) => void sent.push(d) }, { wolf: "w", poolTokens: async () => 777, capacity: 40000 }, 300_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([{ verb: "memory-observe", actor: { kind: "wolf", wolf: "w" }, detail: { count: 777, capacity: 40000 } }]);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(sent).toHaveLength(2);
      stop();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(sent).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("memory activity events", () => {
  it("observation -> memory-observe with pool size and capacity, at most one per 3 s", async () => {
    const { sent, l, advance } = rig();
    l(obs);
    l(obs);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ verb: "memory-observe", actor: { kind: "wolf", wolf: "w" }, domain: "personal", detail: { count: 1234, capacity: 20000 } });
    advance(3001);
    l(obs);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });
  it("a pool-size read that rejects is swallowed: no event, no unhandled rejection, and the next observation still reports", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      let fail = true;
      const { sent, l, advance } = rig({
        poolTokens: async () => {
          if (fail) throw new Error("pool unreadable");
          return 50;
        },
      });
      l(obs);
      await new Promise((r) => setTimeout(r, 10));
      expect(sent).toHaveLength(0);
      expect(unhandled).not.toHaveBeenCalled();
      fail = false;
      advance(3001);
      l(obs);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]!.detail).toEqual({ count: 50, capacity: 20000 });
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
  it("a consolidation batch becomes one memory-consolidate with the topic ids", () => {
    vi.useFakeTimers();
    try {
      const { sent, l } = rig();
      l(topic("a", 7));
      l(topic("b", 7));
      expect(sent).toHaveLength(0);
      vi.advanceTimersByTime(1600);
      expect(sent).toEqual([
        { verb: "memory-consolidate", actor: { kind: "wolf", wolf: "w" }, domain: "personal", detail: { count: 7, topicIds: ["a", "b"] } },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("a record write is a work-record promote on its work item; a contribution with a work target is a graduation promote", () => {
    const { sent, l } = rig();
    l({ ...base, type: "record_written", observationCount: 3, target: { kind: "work", workId: "work-personal-abc" } } as MemoryEvent);
    expect(sent[0]).toMatchObject({ verb: "memory-promote", detail: { kind: "work", workItem: "work-personal-abc" } });
    l({ ...base, type: "contribution_emitted", contributionId: "g-1", lane: "inbox/w", target: { kind: "work", workId: "work-personal-abc" } } as MemoryEvent);
    expect(sent[1]).toMatchObject({ verb: "memory-promote", detail: { kind: "graduation", workItem: "work-personal-abc", ref: "g-1", topicIds: ["g-1"] } });
  });
  it("a contribution -> memory-promote on the domain with the contribution id and den topic; a throwing publisher never escapes", () => {
    const { sent, l } = rig();
    l(contrib);
    expect(sent[0]).toMatchObject({ verb: "memory-promote", target: { kind: "domain", id: "personal" }, detail: { ref: "c-1", topicIds: ["tp1"] } });
    const bad = rig({
      emit: () => {
        throw new Error("boom");
      },
    });
    expect(() => bad.l(contrib)).not.toThrow();
  });
});
