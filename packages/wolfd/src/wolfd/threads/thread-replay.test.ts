/** ThreadReplay.serve on fake req/res: a held resumed stream is released when the client goes away. */
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadEvent } from "@wolfpack/protocol";
import { ThreadReplay } from "./thread-replay.js";

afterEach(() => vi.useRealTimers());

describe("ThreadReplay.serve", () => {
  it("a client that disconnects from a held stream stops receiving events and keepalives", () => {
    vi.useFakeTimers();
    const replay = new ThreadReplay({
      threadId: "t",
      running: () => null,
      detail: () => ({}) as never,
    });
    const req = Object.assign(new EventEmitter(), { headers: { "last-event-id": "ab:0" } }) as unknown as IncomingMessage;
    const write = vi.fn();
    const res = Object.assign(new EventEmitter(), { writeHead: vi.fn(), flushHeaders: vi.fn(), write, end: vi.fn() }) as unknown as ServerResponse;

    replay.serve(req, res, new URL("http://x/stream"), "ab");
    vi.advanceTimersByTime(15_000);
    expect(write).toHaveBeenCalledWith(": ka\n\n"); // held and alive
    write.mockClear();

    res.emit("close");
    replay.broadcast({ type: "message", id: 1 } as ThreadEvent);
    vi.advanceTimersByTime(60_000);
    expect(write).not.toHaveBeenCalled();
  });

  const held = (isClosed = () => false) => {
    const replay = new ThreadReplay({ threadId: "t", running: () => null, detail: () => ({}) as never, closed: isClosed });
    const req = Object.assign(new EventEmitter(), { headers: { "last-event-id": "ab:0" } }) as unknown as IncomingMessage;
    const write = vi.fn();
    const end = vi.fn();
    const res = Object.assign(new EventEmitter(), { writeHead: vi.fn(), flushHeaders: vi.fn(), write, end }) as unknown as ServerResponse;
    return { replay, req, res, write, end };
  };

  it("close() ends a held stream with [DONE] and stops its keepalive", () => {
    vi.useFakeTimers();
    const { replay, req, res, write, end } = held();
    replay.serve(req, res, new URL("http://x/stream"), "ab");
    replay.close();
    expect(write).toHaveBeenLastCalledWith("data: [DONE]\n\n");
    expect(end).toHaveBeenCalledTimes(1);
    write.mockClear();
    vi.advanceTimersByTime(60_000);
    expect(write).not.toHaveBeenCalled();
  });

  it("a closed thread answers a resumed stream with [DONE] instead of holding it", () => {
    const { replay, req, res, write, end } = held(() => true);
    replay.serve(req, res, new URL("http://x/stream"), "ab");
    expect(write).toHaveBeenLastCalledWith("data: [DONE]\n\n");
    expect(end).toHaveBeenCalledTimes(1);
  });
});

describe("ThreadReplay.serve event size", () => {
  /** The events a stream opening with `cursor` sends, each checked against the hub's 1 MiB block limit. */
  const sent = (replay: ThreadReplay, cursor: string) => {
    const req = Object.assign(new EventEmitter(), { headers: { "last-event-id": cursor } }) as unknown as IncomingMessage;
    const blocks: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: (b: string) => blocks.push(b),
      end: vi.fn(),
    }) as unknown as ServerResponse;
    replay.serve(req, res, new URL("http://x/stream"), "ab");
    res.emit("close");
    return blocks
      .filter((b) => b.startsWith("id:"))
      .map((b) => {
        expect(b.length).toBeLessThan(1_048_576);
        return { cursor: /^id: (.*)$/m.exec(b)![1], event: JSON.parse(/^data: (.*)$/m.exec(b)![1]!) };
      });
  };
  const big = "z".repeat(1_500_000);

  it("shortens an oversized tool call and result, keeping their ids", () => {
    const replay = new ThreadReplay({ threadId: "t", running: () => null, detail: () => ({}) as never });
    replay.push({ type: "tool-start", id: replay.nextId(), turnId: "turn-1", callId: "c1", name: "write", args: { path: "a.txt", content: big } } as never);
    replay.push({ type: "tool-end", id: replay.nextId(), turnId: "turn-1", callId: "c1", result: big, isError: false } as never);
    const [start, end] = sent(replay, "ab:0");
    expect(start).toMatchObject({ cursor: "ab:1", event: { callId: "c1", args: { path: "a.txt", _truncated: true } } });
    expect(end).toMatchObject({ cursor: "ab:2", event: { callId: "c1", isError: false } });
    expect(end!.event.result.startsWith("zzz")).toBe(true);
  });

  it("fits a snapshot whose single turn holds more tool output than the limit, marking the cut results", () => {
    const tools = Array.from({ length: 400 }, (_, i) => ({ callId: `c${i}`, name: "bash", args: {}, result: "r".repeat(4096) }));
    const message = { id: "entry-1", role: "assistant", text: "all done", at: "2026-01-01T00:00:00.000Z", tools };
    const replay = new ThreadReplay({ threadId: "t", running: () => null, detail: () => ({ messages: [message] }) as never });
    const [snapshot] = sent(replay, "other:1");
    const [shown] = snapshot!.event.thread.messages;
    expect(shown.text).toBe("all done");
    expect(shown.tools).toHaveLength(400);
    expect(shown.tools[0]).toMatchObject({ callId: "c0", resultTruncated: true });
  });
});
