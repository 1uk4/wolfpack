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
});
