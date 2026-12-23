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
