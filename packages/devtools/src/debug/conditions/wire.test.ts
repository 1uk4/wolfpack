import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { cutStream, dropEvents, reorderEvents, repeatEvents, stallStream } from "./index.mjs";
// @ts-expect-error plain .mjs script
import { createDelay, createEventTap } from "./wire.mjs";

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const listen = async (server: http.Server) => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closing.push(() => (server.close(), server.closeAllConnections()));
  return (server.address() as AddressInfo).port;
};
const freePort = async () => {
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
};

const sse = (type: string, n: number) => `id: b:${n}\ndata: ${JSON.stringify({ n, type })}\n\n`;
const stream = [sse("snapshot", 0), ...[1, 2, 3, 4, 5, 6].map((n) => sse("text-delta", n))].join("");

async function through(faults: unknown[]) {
  const hub = await listen(http.createServer((_q, r) => (r.writeHead(200, { "content-type": "text/event-stream" }), r.end(stream))));
  const tap = await createEventTap({ port: await freePort(), upstream: `http://127.0.0.1:${hub}`, faults });
  closing.push(tap.close);
  const read = async (signal?: AbortSignal) => {
    const got: number[] = [];
    try {
      const res = await fetch(`http://127.0.0.1:${tap.port}/v1/threads/t/stream`, { signal: signal ?? null });
      let text = "";
      for await (const chunk of res.body!) text += Buffer.from(chunk).toString();
      got.push(...[...text.matchAll(/"n":(\d+)/g)].map((m) => Number(m[1])));
    } catch {
      got.push(-1);
    }
    return got;
  };
  return read;
}

describe("event faults on a thread stream", () => {
  it.each([
    ["dropped", () => dropEvents.make("3"), [0, 1, 2, 4, 5]],
    ["repeated", () => repeatEvents.make("3"), [0, 1, 2, 3, 3, 4, 5, 6, 6]],
    ["out of order", () => reorderEvents.make("3"), [0, 1, 2, 4, 3, 5, 6]],
  ])("sends events %s, and says so once it did", async (_label, make, expected) => {
    const fault = make();
    expect(fault.applied()).toEqual(expect.any(String));
    const read = await through([fault]);
    expect(await read()).toEqual(expected);
    expect(fault.applied()).toBeUndefined();
  });

  it("cuts the stream once, and is applied only when the console opened it again", async () => {
    const fault = cutStream.make("2");
    const read = await through([fault]);
    await read();
    expect(fault.applied()).toBe("the stream was cut and the console did not open it again");
    expect(await read()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(fault.applied()).toBeUndefined();
  });

  it("is not applied when the stream is too short for it", async () => {
    const fault = dropEvents.make("100");
    await (
      await through([fault])
    )();
    expect(fault.applied()).toBe("no event was dropped: the console was sent 6");
  });
});

describe("slow link", () => {
  it("holds what passes in each direction", async () => {
    const to = await listen(http.createServer((_q, r) => r.end("ok")));
    const port = await freePort();
    const link = await createDelay({ port, to, delayMs: 60 });
    closing.push(link.close);
    const from = performance.now();
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("ok");
    expect(performance.now() - from).toBeGreaterThanOrEqual(115);
    expect(link.held()).toBeGreaterThan(0);
  });
});

it("drops every event of one type", async () => {
  const fault = dropEvents.make("text-delta");
  expect(await (await through([fault]))()).toEqual([0]);
  expect(fault.applied()).toBeUndefined();
});

it("leaves a stalled stream open and silent", async () => {
  const hub = await listen(http.createServer((_q, r) => (r.writeHead(200, { "content-type": "text/event-stream" }), r.end(`${stream}: ka\n\n`))));
  const fault = stallStream.make("2");
  const tap = await createEventTap({ port: await freePort(), upstream: `http://127.0.0.1:${hub}`, faults: [fault] });
  closing.push(tap.close);
  const res = await fetch(`http://127.0.0.1:${tap.port}/v1/threads/t/stream`, { signal: AbortSignal.timeout(300) });
  const reader = res.body!.getReader();
  let text = "";
  const end = await (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return "closed";
      text += Buffer.from(value).toString();
    }
  })().catch(() => "still open");
  expect(text).toBe([sse("snapshot", 0), sse("text-delta", 1), sse("text-delta", 2)].join(""));
  expect(end).toBe("still open");
  expect(fault.applied()).toBeUndefined();
});

it("can let the hub's pings through a stall, and is applied only once one passed", async () => {
  const ping = "id: b:6\n\n";
  const hub = await listen(http.createServer((_q, r) => (r.writeHead(200, { "content-type": "text/event-stream" }), r.end(`${stream}${ping}`))));
  const fault = stallStream.make("2:pings");
  const tap = await createEventTap({ port: await freePort(), upstream: `http://127.0.0.1:${hub}`, faults: [fault] });
  closing.push(tap.close);
  const res = await fetch(`http://127.0.0.1:${tap.port}/v1/threads/t/stream`, { signal: AbortSignal.timeout(300) });
  let text = "";
  await (async () => {
    for await (const chunk of res.body!) text += Buffer.from(chunk).toString();
  })().catch(() => {});
  expect(text).toBe([sse("snapshot", 0), sse("text-delta", 1), sse("text-delta", 2), ping].join(""));
  expect(fault.name).toBe("fault-stream-stall-after-2-events-pings-pass");
  expect(fault.applied()).toBeUndefined();
});

it("keeps pinging a stalled stream after the hub has ended it, when pings are to pass", async () => {
  const hub = await listen(http.createServer((_q, r) => (r.writeHead(200, { "content-type": "text/event-stream" }), r.end(stream))));
  const fault = stallStream.make("2:pings");
  const tap = await createEventTap({ port: await freePort(), upstream: `http://127.0.0.1:${hub}`, faults: [fault], pingMs: 50 });
  closing.push(tap.close);
  const res = await fetch(`http://127.0.0.1:${tap.port}/v1/threads/t/stream`, { signal: AbortSignal.timeout(300) });
  let text = "";
  await (async () => {
    for await (const chunk of res.body!) text += Buffer.from(chunk).toString();
  })().catch(() => {});
  expect(text).toContain(`${sse("text-delta", 2)}: ping\n\n: ping\n\n`);
  expect(fault.applied()).toBeUndefined();
});

it("stalls one connection only: what a new one is sent passes", async () => {
  const fault = stallStream.make("2");
  const read = await through([fault]);
  const first = new AbortController();
  void read(first.signal);
  await new Promise((r) => setTimeout(r, 100));
  expect(await read(AbortSignal.timeout(300))).toEqual([0, 1, 2, 3, 4, 5, 6]);
  first.abort();
});
