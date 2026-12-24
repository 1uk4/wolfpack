/** Seam: the loop writes (saveLoopWrites, createLoopItem) against a stand-in for the Work API (the system boundary). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Api } from "../../shared/sdk";
import { createLoopItem, saveLoopWrites } from "./service.ts";

type Call = { op: string; body?: unknown; ifMatch?: string };
function fakeApi(
  item: Record<string, unknown> = {},
  existing: { id: string; domain: string; kind: string; title: string }[] = [],
): { api: Api; calls: Call[] } {
  const calls: Call[] = [];
  let etag = 0;
  const work = {
    get: async () => ({ item, etag: `e${++etag}` }),
    update: async (a: { body: unknown }, o?: { ifMatch?: string }) => {
      calls.push({ op: "update", body: a.body, ...(o?.ifMatch ? { ifMatch: o.ifMatch } : {}) });
      return { item };
    },
    list: async () => ({ items: existing, next: null }),
    create: async (a: { body: unknown }) => {
      calls.push({ op: "create", body: a.body });
      return { item: { id: `work-new${calls.length}` } };
    },
  };
  return { api: { work } as unknown as Api, calls };
}
const write = { loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip" }, durationMinutes: 20 } as const;

describe("loop writes", () => {
  it("writes Prompt, cap, then the loop block, one field each with a fresh etag, keeping enabled and lastRun", async () => {
    const { api, calls } = fakeApi({ loop: { repeat: "x", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null } });
    await saveLoopWrites(api, { id: "work-a", write, prompt: "New prompt" });
    assert.deepEqual(calls, [
      { op: "update", body: { section: { name: "Prompt", text: "New prompt" } }, ifMatch: "e1" },
      { op: "update", body: { schedule: { minutes: 20 } }, ifMatch: "e2" },
      { op: "update", body: { loop: { ...write.loop, enabled: false, lastRun: null } }, ifMatch: "e3" },
    ]);
  });

  it("sends only the parts that changed", async () => {
    const { api, calls } = fakeApi({ loop: { repeat: "x", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null } });
    await saveLoopWrites(api, { id: "work-a", write, prompt: "same", prev: { write: { ...write, durationMinutes: 15 }, prompt: "same" } });
    assert.deepEqual(
      calls.map((c) => Object.keys(c.body as object)),
      [["schedule"]],
    );
  });

  it("make-it-a-loop keeps an existing ## Prompt section", async () => {
    const { api, calls } = fakeApi({ body: "## Prompt\nold\n" });
    await saveLoopWrites(api, { id: "work-a", write, prompt: "doc text", promptIfMissing: true });
    assert.deepEqual(
      calls.map((c) => Object.keys(c.body as object)),
      [["schedule"], ["loop"]],
    );
  });

  it("creates a new loop paused under the domain's Loops initiative, then enables it last", async () => {
    const { api, calls } = fakeApi({ loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null } }, [
      { id: "work-init", domain: "personal", kind: "initiative", title: "Loops" },
      { id: "work-other", domain: "work", kind: "initiative", title: "Loops" },
    ]);
    const id = await createLoopItem(api, { title: "Digest", domain: "personal", wolf: "atlas", prompt: "P", settings: { ...write.loop, durationMinutes: 20 } });
    assert.equal(id, "work-new1");
    const created = calls[0]!.body as { partOf: string; kind: string; loop: { enabled: boolean } };
    assert.deepEqual([calls[0]!.op, created.kind, created.partOf, created.loop.enabled], ["create", "task", "work-init", false]);
    assert.deepEqual(
      calls.slice(1).map((c) => Object.keys(c.body as object)),
      [["section"], ["schedule"], ["loop"]],
    );
    assert.equal((calls[3]!.body as { loop: { enabled: boolean } }).loop.enabled, true);
  });

  it("makes the Loops initiative first when the domain has none", async () => {
    const { api, calls } = fakeApi({ loop: { repeat: "0 8 * * *", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null } });
    await createLoopItem(api, { title: "Digest", domain: "personal", wolf: "atlas", prompt: "P", settings: { ...write.loop, durationMinutes: 20 } });
    assert.deepEqual(calls[0]!.body, { kind: "initiative", domain: "personal", title: "Loops", assignee: "atlas", standing: true });
    assert.equal((calls[1]!.body as { partOf: string }).partOf, "work-new1");
  });
});
