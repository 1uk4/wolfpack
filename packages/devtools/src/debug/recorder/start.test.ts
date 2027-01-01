import { channel } from "node:diagnostics_channel";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { parseRecord, type DebugRecord } from "@wolfpack/debug";
import { startRecording } from "./start.js";

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

const record = () => {
  const records: DebugRecord[] = [];
  const stop = startRecording({ src: "hub", write: (batch) => records.push(...batch) });
  closers.push(stop);
  return { records, stop };
};

const serve = async () => {
  const published = channel("wolfpack:hub.request");
  const server = http.createServer((req, res) => {
    published.publish({ req, res, m: { route: { path: "/v1/threads/:id/submit" }, params: { id: "w1/home" } } });
    res.writeHead(200);
    res.write("héllo ");
    res.end(Buffer.from("world"));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/threads/w1%2Fhome/submit?token=SECRET`;
};

describe("hub recorder", () => {
  it("records a published request as a span with its body bytes, and gives the caller its trace", async () => {
    const { records, stop } = record();
    const res = await fetch(await serve(), { headers: { "idempotency-key": "msg-1", authorization: "Bearer SECRET" } });
    await res.text();
    await new Promise((r) => setTimeout(r, 20));
    stop();
    const spans = records.filter((r) => r.name === "request");
    const trace = /^trace;desc="([0-9a-f]{16})"$/.exec(res.headers.get("server-timing")!)![1];
    expect(spans).toMatchObject([
      { v: 1, src: "hub", kind: "span", bytes: 12, trace, ids: { thread: "w1/home", msg: "msg-1" }, tags: { route: "/v1/threads/:id/submit" } },
    ]);
    expect(spans[0]!.ms).toBeGreaterThan(0);
    expect(records.filter((r) => !parseRecord(r))).toEqual([]);
    expect(JSON.stringify(records)).not.toContain("SECRET");
  });

  it("samples how long the event loop was held up", async () => {
    const { records, stop } = record();
    await new Promise((r) => setTimeout(r, 30));
    const until = Date.now() + 150;
    while (Date.now() < until);
    await new Promise((r) => setTimeout(r, 30));
    stop();
    const max = records.find((r) => r.name === "loop.delay.max")!;
    expect(max.ms).toBeGreaterThan(100);
  });
});
