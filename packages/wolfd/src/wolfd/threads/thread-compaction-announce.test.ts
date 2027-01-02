/** The thread stream announces `context-changed` once when a compaction starts and once when it ends (automatic from the engine snapshot, or manual). */
import { describe, expect, it, vi } from "vitest";
import { createFocusStore } from "../adapters/focus-store.js";
import { ThreadRuntime } from "./thread.js";

const host = () =>
  ({
    name: "w",
    focus: createFocusStore(undefined),
    settleMs: 10,
    closing: () => false,
    emitWolf() {},
    onError() {},
    stallTimeoutMs: 0,
    den: undefined,
  }) as never;

const snap = (compactions: unknown[]) => ({
  type: "snapshot",
  entries: [],
  tools: [],
  nestedTools: [],
  compactions,
  inbox: [],
  agent: {},
  usage: { models: {}, tools: {} },
});

function fake(opts: { initial?: unknown[]; rejectCompact?: boolean } = {}) {
  const queue: unknown[][] = [];
  let wake: (() => void) | undefined;
  let finish: ((status?: "ok" | "failed") => void) | undefined;
  const conv = {
    id: "1",
    async compact() {
      if (opts.rejectCompact) throw new Error("not admitted");
      return { done: new Promise<{ status: "ok" | "failed" }>((r) => (finish = (status = "ok") => r({ status }))) };
    },
    async watch() {
      return {
        snapshot: snap(opts.initial ?? []),
        batches: (async function* () {
          while (true) {
            const b = queue.shift();
            if (b) yield b;
            else await new Promise<void>((r) => (wake = r));
          }
        })(),
        stop: async () => {},
      };
    },
  };
  return {
    conv,
    push: (b: unknown[]) => {
      queue.push(b);
      wake?.();
    },
    finish: (status?: "ok" | "failed") => finish?.(status),
  };
}

const changes = (rt: ThreadRuntime) => {
  const seen: boolean[] = [];
  rt.observe((ev) => {
    if (ev.type === "context-changed") seen.push(ev.compacting);
  });
  return seen;
};

describe("context-changed", () => {
  it("is announced once at the start and once at the end of an automatic compaction, not per snapshot", async () => {
    const f = fake();
    const rt = new ThreadRuntime({ id: "w/home" } as never, f.conv as never, host());
    await rt.attach();
    const seen = changes(rt);
    f.push([snap([{ id: 1 }])]);
    f.push([snap([{ id: 1 }])]);
    await vi.waitFor(() => expect(seen).toEqual([true]));
    f.push([snap([])]);
    f.push([snap([])]);
    await vi.waitFor(() => expect(seen).toEqual([true, false]));
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([true, false]);
  });

  it("is announced as not compacting after a fresh start, so the context ring is reloaded", async () => {
    const f = fake();
    const rt = new ThreadRuntime({ id: "w/home" } as never, f.conv as never, host());
    await rt.attach();
    const seen = changes(rt);
    f.push([{ type: "message_end", entry: { id: 1, kind: "pi.reset", model: [{ role: "user", content: "page", timestamp: 0 }] } }]);
    await vi.waitFor(() => expect(seen).toEqual([false]));
  });

  it("is announced at the start and the end of a manual compaction", async () => {
    const f = fake();
    const rt = new ThreadRuntime({ id: "w/home" } as never, f.conv as never, host());
    await rt.attach();
    const seen = changes(rt);
    await rt.compact(undefined, () => {});
    expect(seen).toEqual([true]);
    f.finish();
    await vi.waitFor(() => expect(seen).toEqual([true, false]));
  });

  it("is announced when the thread attaches in the middle of an automatic compaction", async () => {
    const f = fake({ initial: [{ id: 1 }] });
    const rt = new ThreadRuntime({ id: "w/home" } as never, f.conv as never, host());
    const seen = changes(rt);
    await rt.attach();
    expect(seen).toEqual([true]);
    f.push([snap([])]);
    await vi.waitFor(() => expect(seen).toEqual([true, false]));
  });

  it("announces the end once when a manual compaction fails", async () => {
    const f = fake();
    const rt = new ThreadRuntime({ id: "w/home" } as never, f.conv as never, host());
    await rt.attach();
    const seen = changes(rt);
    await rt.compact(undefined, () => {});
    f.finish("failed");
    await vi.waitFor(() => expect(seen).toEqual([true, false]));
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([true, false]);
  });

  it("announces nothing when the compaction is not admitted", async () => {
    const f = fake({ rejectCompact: true });
    const rt = new ThreadRuntime({ id: "w/home" } as never, f.conv as never, host());
    await rt.attach();
    const seen = changes(rt);
    await expect(rt.compact(undefined, () => {})).rejects.toThrow("not admitted");
    expect(seen).toEqual([]);
  });

  it("keeps compacting true when a manual compaction ends while an automatic one is still running", async () => {
    const f = fake();
    const rt = new ThreadRuntime({ id: "w/home" } as never, f.conv as never, host());
    await rt.attach();
    const seen = changes(rt);
    f.push([snap([{ id: 1 }])]);
    await vi.waitFor(() => expect(seen).toEqual([true]));
    await rt.compact(undefined, () => {});
    f.finish();
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([true]);
    f.push([snap([])]);
    await vi.waitFor(() => expect(seen).toEqual([true, false]));
  });
});
