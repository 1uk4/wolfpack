import { channel } from "node:diagnostics_channel";
import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRecord, type DebugRecord } from "@wolfpack/debug";
import { wolfProbes } from "./probes/index.js";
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

describe("wolf recorder", () => {
  const publish = (name: string, message: unknown) => channel(`wolfpack:wolf.${name}`).publish(message);
  const recordWolf = () => {
    const records: DebugRecord[] = [];
    const stop = startRecording({ src: "wolf", probes: wolfProbes, write: (batch) => records.push(...batch) });
    closers.push(stop);
    return { records, stop };
  };
  const submit = async (msg: string, messageId: string, disposition: string, during: () => unknown = () => {}) => {
    const req = { headers: { "idempotency-key": msg } };
    const res = new EventEmitter();
    publish("submit", { req, res, thread: "w1/home" });
    await during();
    publish("submit", { req, thread: "w1/home", conversation: "7", ack: { messageId, disposition } });
    res.emit("close");
  };
  const engine = (...batch: unknown[]) => publish("engine", { thread: "w1/home", conversation: "7", batch });

  it("maps queued messages that were re-sent as one to the reply that took them, without storing their text", async () => {
    const { records, stop } = recordWolf();
    await submit("m1", "2", "steered");
    await submit("m2", "3", "steered");
    publish("resent", { thread: "w1/home", from: [2, 3], to: "9" });
    engine({ type: "submission", record: { id: 9, type: "input", status: "placed", content: "SECRET" } });
    engine({ type: "run_start", inputs: [9] }, { type: "run_end", inputs: [9] });
    engine({ type: "submission", record: { id: 9, type: "input", status: "done" } });
    stop();
    const of = (name: string) => records.filter((r) => r.name === name).map((r) => [r.ids?.msg, r.tags?.stage]);
    expect(of("reply")).toEqual([
      ["m1", "turn-9"],
      ["m2", "turn-9"],
    ]);
    expect(of("input.placed").map(([msg]) => msg)).toEqual(["m1", "m2"]);
    expect(of("wait")).toEqual([
      ["m1", "queued-behind-turn"],
      ["m2", "queued-behind-turn"],
    ]);
    expect(records.filter((r) => !parseRecord(r))).toEqual([]);
    expect(JSON.stringify(records)).not.toContain("SECRET");
  });

  it("gives a hub read made while a message is being taken its id and the hub's trace, and a later read neither", async () => {
    const hub = http.createServer((_req, res) => res.writeHead(200, { "server-timing": `trace;desc="${"c".repeat(16)}"` }).end("SECRET"));
    await new Promise<void>((r) => hub.listen(0, "127.0.0.1", r));
    closers.push(() => hub.close());
    const url = `http://127.0.0.1:${(hub.address() as AddressInfo).port}`;
    vi.stubEnv("WORK_ENDPOINT", url);
    const { records, stop } = recordWolf();
    const read = async () => (await fetch(`${url}/v1/work/x?token=SECRET`)).text();
    await submit("m1", "2", "started", read);
    await read();
    await new Promise((r) => setTimeout(r, 20));
    stop();
    vi.unstubAllEnvs();
    expect(records.filter((r) => r.tags?.stage === "hub-read")).toMatchObject([{ trace: "c".repeat(16), ids: { thread: "w1/home", msg: "m1" } }, { ids: {} }]);
    expect(JSON.stringify(records)).not.toContain("SECRET");
  });
});
