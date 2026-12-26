import { describe, expect, it } from "vitest";
import { wolfApi } from "./v1-helpers.js";

const frame = (id: string, e: object) => `id: ${id}\ndata: ${JSON.stringify(e)}\n\n`;
const env = (seq: number) => ({ id: seq, at: "2026-01-01T00:00:00.000Z", actor: { id: "w", kind: "wolf" }, threadId: "w/home" });
/** A stream that sends `frames` then stays open (or closes when `end`). */
function sse(frames: string[], end = false): typeof fetch {
  return (async (_u: unknown, init?: RequestInit) => {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const f of frames) c.enqueue(enc.encode(f));
        if (end) c.close();
        init?.signal?.addEventListener("abort", () => {
          try {
            c.error(new DOMException("aborted", "AbortError"));
          } catch {
            /* closed */
          }
        });
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

describe("wolfApi.watchTurn", () => {
  it("skips the snapshot, yields events and stops right after turn-end although the server keeps the stream open", async () => {
    const f = sse([
      frame("1:1", { ...env(1), type: "snapshot" }),
      frame("1:2", { ...env(2), type: "turn-end", turnId: "t1", reason: "complete" }),
      frame("1:3", { ...env(3), type: "turn-end", turnId: "t2", reason: "complete" }),
    ]);
    const types: string[] = [];
    for await (const e of wolfApi("http://hub.test", { fetch: f }).watchTurn("w/home")) types.push(`${e.type}:${e.id}`);
    expect(types).toEqual(["turn-end:2"]);
  });

  it("fails loudly when the turn never ends within the timeout", async () => {
    const f = sse([frame("1:1", { ...env(1), type: "snapshot" })]);
    const run = async () => {
      for await (const _ of wolfApi("http://hub.test", { fetch: f }).watchTurn("w/home", { timeoutMs: 50 })) {
        /* drain */
      }
    };
    await expect(run()).rejects.toThrow(/watchTurn timed out/);
  });

  it("throws when the stream closes without a turn-end", async () => {
    const f = sse([], true);
    const run = async () => {
      for await (const _ of wolfApi("http://hub.test", { fetch: f }).watchTurn("w/home")) {
        /* drain */
      }
    };
    await expect(run()).rejects.toThrow(/ended without a turn-end/);
  });

  it("ends at once when the caller's signal is already aborted", async () => {
    const f = sse([frame("1:1", { ...env(1), type: "snapshot" })]);
    const t0 = Date.now();
    for await (const _ of wolfApi("http://hub.test", { fetch: f }).watchTurn("w/home", { signal: AbortSignal.abort() })) {
      /* drain */
    }
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
