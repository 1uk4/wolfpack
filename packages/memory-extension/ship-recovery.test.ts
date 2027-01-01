// A distill lost to a stop, a hub outage or a model failure is made up: each case ends with the summary in the feature exactly once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFocusStore } from "@wolfpack/memory";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "@wolfpack/engine";
import createTasksExtension from "./unified-tasks.js";
import { waitForShips } from "./ship-queue.js";
import { seedNote, shipHub, type Hub } from "./__fixtures__/ship-hub.js";

let den: string;
let hub: Hub;
let distills: string[];
let modelFails: number;
/** Held distill calls, by task. */
let held: Map<string, Promise<void>>;
/** Answers every held call, so none outlives its test. */
let releases: Array<() => void>;
let started: Array<ReturnType<typeof createTasksExtension>>;

const engine = {
  call: async (step: string, _schema: unknown, req: { prompt: string }) => {
    if (step === "workLog") return { lines: [{ kind: "change", text: "did the thing", from: ["o1"] }] };
    if (step !== "workDistill") return { lines: [] };
    const task = /work-w-\w+/.exec(req.prompt)![0];
    distills.push(task);
    if (task === "work-w-T" && modelFails > 0 && modelFails--) throw new Error("model down");
    await held.get(task);
    return { lines: [{ group: "Changes", text: `summary of ${task}` }] };
  },
  usage: { summarize: () => ({}) },
} as unknown as Engine;

const context = (wolfName = "howler", wolfDen = den) => ({ wolfDen, wolfName, domains: ["w"], wolfConfig: {}, capabilities: {} }) as never;
const make = (shipRetryMs: number[] = [10, 10, 10], factory = createTasksExtension, extra: Record<string, unknown> = {}, ctx = context()) => {
  const ext = factory({ engine: () => engine, workLog: "append", shipRetryMs, shipCatchUpMs: 10, ...extra }, ctx);
  started.push(ext);
  return ext;
};
const ship = async (ext: ReturnType<typeof make>, id = "work-w-T") => {
  createFocusStore(den).setForConversation(1, { itemId: id, workspace: "w", since: "now", featureId: "work-w-F" });
  await ext.tools!.find((t) => t.name === "task_done")!.execute({}, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 } as never);
};
/** The old process is gone (its held calls never answer) and a new one starts. */
const restart = async (ext: ReturnType<typeof make>, shipRetryMs?: number[]) => {
  await ext.lifecycle!.stop!();
  held = new Map();
  vi.resetModules();
  const { default: fresh } = await import("./unified-tasks.js");
  make(shipRetryMs, fresh).onEngineReady!({} as never);
};
const landed = (id = "work-w-T") =>
  vi.waitFor(() => {
    expect(hub.summaries(id)).toBe(1);
    expect(hub.notes(id)).toBe(1);
  });
const hubDown = (when: (method: string, path: string) => boolean = () => true) => (hub.down = when);
const hubUp = () => (hub.down = () => false);
/** A call that answers only after the test: the process that made it is gone. */
const never = () => new Promise<void>((r) => releases.push(r));
/** T's distill waits behind U's held one, so the hub can drop before T's starts. */
const shipBehind = async (ext: ReturnType<typeof make>) => {
  held.set("work-w-U", never());
  const release = () => releases.forEach((r) => r());
  await ship(ext, "work-w-U");
  await ship(ext);
  return release;
};
const drain = () => waitForShips(den, 2000);

beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "shr-"));
  hub = shipHub();
  distills = [];
  modelFails = 0;
  held = new Map();
  releases = [];
  started = [];
  seedNote(den);
  vi.stubEnv("PI_SUBAGENT_AGENT", "");
  vi.stubEnv("WORK_ENDPOINT", "http://127.0.0.1:1");
  vi.stubEnv("WORK_TOKEN", "t");
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => hub.fetch(url, init));
});
afterEach(async () => {
  for (const ext of started) await ext.lifecycle!.stop!();
  for (const release of releases) release();
  await drain();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(den, { recursive: true, force: true });
});

describe("ship notes recovery", () => {
  it.each([
    ["before the distill", () => true],
    ["during the append", (method: string, path: string) => method === "POST" && path === "work-w-F/record"],
  ])("a hub drop %s is made up in the same process", async (_at, when) => {
    const ext = make([10, 50, 50, 50]);
    const release = await shipBehind(ext);
    hubDown(when);
    release();
    await drain();
    expect(hub.summaries("work-w-T")).toBe(0);
    hubUp();
    await landed();
    await landed("work-w-U");
  });

  it.each([
    ["before the distill", () => true],
    ["during the append", (method: string, path: string) => method === "POST" && path === "work-w-F/record"],
  ])("a hub drop %s that lasts until a restart is made up by the next start", async (_at, when) => {
    const ext = make([]);
    const release = await shipBehind(ext);
    hubDown(when);
    release();
    await drain();
    hubUp();
    await restart(ext);
    await landed();
    await landed("work-w-U");
  });

  it.each(["in the same process", "only after a restart"])("a hub drop between stage and rollup, back %s", async (back) => {
    let dropped = false;
    hub.down = (method) => {
      if (dropped) return true;
      dropped = method === "PATCH";
      return false;
    };
    const ext = make(back === "in the same process" ? [10, 50, 50, 50] : []);
    await ship(ext);
    await drain();
    expect(hub.summaries("work-w-T")).toBe(0);
    hubUp();
    if (back !== "in the same process") await restart(ext);
    await landed();
  });

  it("a hub that is down at start is tried again", async () => {
    held.set("work-w-T", never());
    const ext = make();
    await ship(ext);
    hubDown();
    await restart(ext, [10, 50, 50, 50]);
    await new Promise((r) => setTimeout(r, 20));
    expect(hub.summaries("work-w-T")).toBe(0);
    hubUp();
    await landed();
  });

  it("a failing model is tried again until it recovers, without holding up the next task", async () => {
    modelFails = 2;
    const ext = make([30, 30, 30]);
    await ship(ext);
    await ship(ext, "work-w-U");
    await landed("work-w-U");
    await landed();
    expect(distills.filter((id) => id === "work-w-T")).toHaveLength(3);
  });

  it("a model that stays down is given up after the last pause", async () => {
    modelFails = 100;
    await ship(make([5, 5]));
    await vi.waitFor(() => expect(distills).toHaveLength(3));
    await new Promise((r) => setTimeout(r, 40));
    expect(distills).toHaveLength(3);
  });

  it("an append the hub applied but never answered times out, and the retry does not double it", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let hung = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const res = await hub.fetch(url, init);
      if (init.method !== "POST" || !url.endsWith("work-w-F/record") || hung++) return res;
      return new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    await ship(make());
    await vi.advanceTimersByTimeAsync(19_000);
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    await drain();
    await new Promise((r) => setTimeout(r, 60));
    expect(warn).toHaveBeenCalledWith("[tasks] ship distill failed:", expect.stringContaining("append failed"));
    // The retry found the line there: no second model call, no second line.
    expect(distills).toHaveLength(1);
    expect(hub.summaries("work-w-T")).toBe(1);
    warn.mockRestore();
  });

  it("a write the hub refuses for good is not tried again", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
      init.method === "POST" && url.endsWith("work-w-F/record")
        ? new Response(JSON.stringify({ error: { code: "forbidden", message: "not yours" } }), { status: 403 })
        : hub.fetch(url, init),
    );
    await ship(make([5, 5]));
    await drain();
    await new Promise((r) => setTimeout(r, 60));
    expect(distills).toHaveLength(1);
  });

  it("stop cancels a waiting retry and the start-up catch-up", async () => {
    modelFails = 100;
    const ext = make([30, 30], createTasksExtension, { shipCatchUpMs: 30 });
    await ship(ext);
    await drain();
    ext.onEngineReady!({} as never);
    await ext.lifecycle!.stop!();
    await new Promise((r) => setTimeout(r, 100));
    expect(distills).toEqual(["work-w-T"]);
  });

  const LOG = "## Record\n\n- 09:00 [x\u00b7change] did the thing <!-- src:o0 -->";
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const lost = (id: string, extra: Record<string, unknown> = {}) => hub.add(id, { stage: "shipped", updated: daysAgo(2), body: LOG, ...extra });

  it("two wolves starting together on one hub each summarize only their own tasks, once", async () => {
    lost("work-w-mine");
    lost("work-w-theirs", { assignee: "otter" });
    lost("work-w-nobodys", { assignee: "owner" });
    const calls: Record<string, string[]> = { howler: [], otter: [] };
    for (const wolf of ["howler", "otter"]) {
      const own = {
        ...engine,
        call: (step: string, schema: never, req: never) => {
          if (step === "workDistill") calls[wolf]!.push(/work-w-\w+/.exec((req as { prompt: string }).prompt)![0]);
          return engine.call(step as never, schema, req);
        },
      };
      make([], createTasksExtension, { engine: () => own }, context(wolf, join(den, wolf))).onEngineReady!({} as never);
    }
    await vi.waitFor(() => expect([hub.summaries("work-w-mine"), hub.summaries("work-w-theirs")]).toEqual([1, 1]));
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toEqual({ howler: ["work-w-mine"], otter: ["work-w-theirs"] });
  });

  it("a start makes up at most six recent ships, newest first, and none while ship notes are queued", async () => {
    const waiting = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `work-w-w${n}`);
    waiting.forEach((id, i) => lost(id, { updated: daysAgo(1 + i / 10) }));
    lost("work-w-old", { updated: daysAgo(30) });
    held.set("work-w-U", never());
    const ext = make([]);
    await ship(ext, "work-w-U");
    ext.onEngineReady!({} as never);
    await new Promise((r) => setTimeout(r, 60));
    expect(distills).toEqual(["work-w-U"]);
    releases.forEach((r) => r());
    await vi.waitFor(() => expect(distills).toHaveLength(7));
    await new Promise((r) => setTimeout(r, 60));
    expect(distills.slice(1)).toEqual(waiting.slice(0, 6));
  });
});
