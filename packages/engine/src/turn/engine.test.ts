/** Engine interface smoke test: real pi-durable, real sqlite, no model calls. */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Durable from "@earendil-works/pi-durable";
import type { Conversation } from "@earendil-works/pi-durable";
import { createCompactionHistory } from "./compaction.js";
import { openWolfEngine, engineVersion } from "./index.js";

let deliver: (events: unknown[]) => unknown;
let attached: unknown;
vi.mock("@earendil-works/pi-durable", async (original) => {
  const durable = await original<typeof Durable>();
  const watchEvents: typeof durable.watchEvents = async (...args) => {
    const stream = await durable.watchEvents(...args);
    attached = stream.snapshot;
    return { ...stream, start: (listener) => stream.start((deliver = listener as unknown as typeof deliver) as unknown as typeof listener) };
  };
  return { ...durable, watchEvents };
});

let dir: string;
let store: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wolf-engine-"));
  store = join(dir, "session.sqlite");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const model = { provider: "anthropic", modelId: "claude-haiku-5-5" };

describe("openWolfEngine", () => {
  it("reports the installed engine version", () => {
    expect(engineVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("opens a store, creates the root conversation idempotently, configures and watches (no turn)", async () => {
    const engine = await openWolfEngine(store, { cwd: dir });
    try {
      expect(engine.backup).toBeUndefined(); // fresh store: nothing to back up
      const a = await engine.conversations.root({ model });
      const b = await engine.conversations.root({ model });
      expect(b.id).toBe(a.id);
      await a.configure({ model, thinkingLevel: null, cwd: dir });
      const w = await a.watch();
      expect(w.snapshot.type).toBe("snapshot");
      expect(w.snapshot.run).toBeUndefined();
      expect(w.snapshot.agent.cwd).toBe(dir);
      await w.stop();
      const again = await engine.conversations.get(a.id);
      expect(again?.id).toBe(a.id);
      expect(await engine.conversations.get("99999")).toBeUndefined();
      const other = await engine.conversations.create({ model });
      expect(other.id).not.toBe(a.id);
      await a.abort(); // idle abort is a no-op
      engine.resume();
    } finally {
      await engine.close();
    }
  });

  it("rejects unknown tool names", async () => {
    const engine = await openWolfEngine(store, { cwd: dir });
    try {
      const c = await engine.conversations.root({ model });
      await expect(c.configure({ tools: ["nope"] })).rejects.toThrow(/unknown tool/);
    } finally {
      await engine.close();
    }
  });

  it("backs up an existing store on first open, once per engine version", async () => {
    await (await openWolfEngine(store, { cwd: dir })).close();
    const e1 = await openWolfEngine(store, { cwd: dir });
    expect(e1.backup).toBeDefined();
    expect(existsSync(e1.backup!.dir)).toBe(true);
    await e1.close();
    const e2 = await openWolfEngine(store, { cwd: dir });
    expect(e2.backup).toBeUndefined();
    await e2.close();
  });
});

describe("contextStats compaction history", () => {
  it("adds compactions appended after an earlier read, across pages, concurrent reads and forks, without counting any twice", async () => {
    const engine = await openWolfEngine(store, { cwd: dir });
    try {
      const c = await engine.conversations.root({ model });
      const append = (kind: "bench.note" | "pi.compaction", at: number, times = 1) =>
        engine.harness.commit(async (tx) => {
          let id = 0;
          for (let i = 0; i < times; i++) {
            const draft = { kind, model: [{ role: "user" as const, content: "s", timestamp: at }] };
            id = (await tx.appendEntry(Number(c.id) as never, draft)).id;
          }
          return id;
        }, BACKGROUND_CONTEXT);
      const history = async (conv = c) => (await conv.contextStats()).compactions;

      expect(await history()).toEqual({ count: 0 });
      await append("pi.compaction", 1000);
      const forkAt = await append("bench.note", 1, 450);
      expect(await history()).toEqual({ count: 1, lastAt: 1000 });
      await append("pi.compaction", 2000);
      await append("bench.note", 1, 250);
      expect(await Promise.all([history(), history(), history()])).toEqual(Array(3).fill({ count: 2, lastAt: 2000 }));
      await append("bench.note", 1);
      expect(await history()).toEqual({ count: 2, lastAt: 2000 });

      const root = await engine.harness.conversation(Number(c.id) as never, BACKGROUND_CONTEXT);
      const fork = await root!.fork(forkAt as never, { ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
      expect(await history(await engine.conversations.get(String(fork.id)).then((f) => f!))).toEqual({ count: 1, lastAt: 1000 });
    } finally {
      await engine.close();
    }
  });
});

describe("createCompactionHistory", () => {
  async function setup() {
    const engine = await openWolfEngine(store, { cwd: dir });
    const id = Number((await engine.conversations.root({ model })).id) as never;
    const real = (await engine.harness.conversation(id, BACKGROUND_CONTEXT))!;
    const seen = { items: 0, onPage: async () => {} };
    const conv = {
      id: real.id,
      entries: async (...args: Parameters<Conversation["entries"]>) => {
        const page = await real.entries(...args);
        seen.items += page.items.length;
        await seen.onPage();
        return page;
      },
    } as unknown as Conversation;
    const append = (kind: "bench.note" | "pi.compaction", at?: number, times = 1) =>
      engine.harness.commit(async (tx) => {
        for (let i = 0; i < times; i++) {
          await tx.appendEntry(id, { kind, ...(at ? { model: [{ role: "user" as const, content: "s", timestamp: at }] } : {}) });
        }
      }, BACKGROUND_CONTEXT);
    return { engine, conv, seen, append, history: createCompactionHistory() };
  }

  it("reads from storage only what was appended since the last read", async () => {
    const { engine, conv, seen, append, history } = await setup();
    try {
      await append("bench.note", 1, 450);
      await history(conv);
      seen.items = 0;
      await append("pi.compaction", 1000);
      expect(await history(conv)).toEqual({ count: 1, resets: 0, lastAt: 1000 });
      expect(seen.items).toBe(1);
    } finally {
      await engine.close();
    }
  });

  it("shares one first scan between concurrent reads, and a joined read includes what was appended meanwhile", async () => {
    const { engine, conv, seen, append, history } = await setup();
    try {
      await append("pi.compaction", 1000);
      await append("bench.note", 1, 450);
      let joined: ReturnType<typeof history> | undefined;
      seen.onPage = async () => {
        seen.onPage = async () => {};
        await append("pi.compaction", 2000);
        joined = history(conv);
      };
      const first = await history(conv);
      expect(first).toEqual({ count: 1, resets: 0, lastAt: 1000 });
      expect(await joined).toEqual({ count: 2, resets: 0, lastAt: 2000 });
      expect(seen.items).toBe(452);
    } finally {
      await engine.close();
    }
  });

  it("scans again after a failed first scan", async () => {
    const { engine, conv, seen, append, history } = await setup();
    try {
      await append("pi.compaction", 1000);
      seen.onPage = async () => {
        seen.onPage = async () => {};
        throw new Error("disk gone");
      };
      const failed = [history(conv), history(conv)];
      for (const read of failed) await expect(read).rejects.toThrow("disk gone");
      expect(await history(conv)).toEqual({ count: 1, resets: 0, lastAt: 1000 });
    } finally {
      await engine.close();
    }
  });

  it("counts a compaction without a timestamp and keeps the last known time", async () => {
    const { engine, conv, append, history } = await setup();
    try {
      await append("pi.compaction");
      expect(await history(conv)).toEqual({ count: 1, resets: 0 });
      await append("pi.compaction", 1000);
      expect(await history(conv)).toEqual({ count: 2, resets: 0, lastAt: 1000 });
      await append("pi.compaction");
      expect(await history(conv)).toEqual({ count: 3, resets: 0, lastAt: 1000 });
    } finally {
      await engine.close();
    }
  });
});

describe("watch with a recent window", () => {
  it("loses no entry that arrives while a resync snapshot reads the history", async () => {
    const engine = await openWolfEngine(store, { cwd: dir });
    try {
      const c = await engine.conversations.root({ model });
      const append = (times: number, draft: object = {}) =>
        engine.harness.commit(async (tx) => {
          const ids: number[] = [];
          for (let i = 0; i < times; i++) ids.push(Number((await tx.appendEntry(Number(c.id) as never, { kind: "pi.user", ...draft } as never)).id));
          return ids;
        }, BACKGROUND_CONTEXT);
      const old = await append(500);
      const [cut] = await append(1, { kind: "pi.compaction", head: old.at(-1) });
      const w = await c.watch({ recent: 100 });
      const batches = w.batches[Symbol.asyncIterator]();
      deliver([attached]);
      const resync = batches.next();
      const [added] = await append(1);
      const [snapshot] = (await resync).value as [typeof w.snapshot];
      expect(snapshot.entries.map((e) => Number(e.id))).toEqual([...old.slice(-99), cut]);
      const later = (await batches.next()).value as { type: string; entry?: { id: number } }[];
      expect(later.filter((e) => e.type === "entry_appended").map((e) => Number(e.entry!.id))).toEqual([added]);
      await w.stop();
    } finally {
      await engine.close();
    }
  });

  it("hands out the raw snapshot when the history read of a resync fails, and goes on", async () => {
    const reports: unknown[] = [];
    const engine = await openWolfEngine(store, { cwd: dir, onReport: (e) => reports.push(e) });
    try {
      const c = await engine.conversations.root({ model });
      await engine.harness.commit((tx) => tx.appendEntry(Number(c.id) as never, { kind: "pi.user" } as never), BACKGROUND_CONTEXT);
      const w = await c.watch({ recent: 100 });
      const batches = w.batches[Symbol.asyncIterator]();
      const raw = (await engine.harness.conversation(Number(c.id) as never, BACKGROUND_CONTEXT))!;
      const read = vi.spyOn(Object.getPrototypeOf(raw) as Conversation, "entries").mockRejectedValueOnce(new Error("read failed"));
      deliver([attached]);
      expect((await batches.next()).value).toEqual([attached]);
      expect(reports).toEqual([new Error("read failed")]);
      read.mockRestore();
      deliver([attached]);
      expect((await batches.next()).done).toBe(false);
      await w.stop();
    } finally {
      await engine.close();
    }
  });
});
