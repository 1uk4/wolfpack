import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { parseRecord, renderReport } from "@wolfpack/debug";
// @ts-expect-error plain .mjs script
import { createDebugCollector } from "./runtime-preview-debug.mjs";
// @ts-expect-error plain .mjs script
import { createSlotProxy } from "./runtime-preview-slot-proxy.mjs";

const open: http.Server[] = [];
const dirs: string[] = [];
const listen = async (s: http.Server) => {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  open.push(s);
  return (s.address() as AddressInfo).port;
};
const tmp = () => (dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), "debug-runs-"))), dirs.at(-1)!);
afterEach(() => {
  open.splice(0).forEach((s) => s.close());
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true }));
});

const NOW = Date.UTC(2030, 0, 10);
const front = async (dir: string, reached: string[] = [], build: object = { commit: "abc123", dirty: false }) => {
  const hub = await listen(http.createServer((q, r) => (reached.push(q.url!), r.end("hub"))));
  const debug = createDebugCollector({ parse: parseRecord, dir, header: () => build, now: () => NOW });
  const port = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: 1 }, hub: { url: `http://127.0.0.1:${hub}`, token: "SECRET" }, debug }));
  return `http://127.0.0.1:${port}/__debug`;
};
const record = { v: 1, t: 5, src: "console", kind: "span", name: "request", ms: 3 };
const send = (base: string, records: unknown[], headers: Record<string, string> = {}) =>
  fetch(`${base}/records`, { method: "POST", headers, body: records.map((r) => JSON.stringify(r)).join("\n") });
const lines = async (base: string) =>
  (await (await fetch(`${base}/run`)).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

describe("preview debug collector", () => {
  it("keeps the listed records of a run under a header, drops the rest, and sends nothing to the hub", async () => {
    const reached: string[] = [];
    const base = await front(tmp(), reached);
    expect((await fetch(`${base}/run`)).status).toBe(404);
    const res = await send(base, [record, { ...record, text: "a message" }], { authorization: "Bearer browser-token" });
    expect(await res.json()).toEqual({ accepted: 1, rejected: 1 });
    const [header, ...records] = await lines(base);
    expect(header).toMatchObject({ v: 1, commit: "abc123", dirty: false, build: "next-dev", dataSize: null, conditions: ["live-hub"], repeat: 1 });
    expect(typeof header.load).toBe("number");
    expect(records).toEqual([record]);
    expect(reached).toEqual([]);
  });

  it("heads a run with the data sizes the run's owner gives", async () => {
    const debug = createDebugCollector({ parse: parseRecord, dir: tmp(), header: () => ({ dataSize: { kbEntries: 80 } }), now: () => NOW });
    const port = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: 1 }, hub: { url: "http://127.0.0.1:1" }, debug }));
    const base = `http://127.0.0.1:${port}/__debug`;
    await send(base, [record]);
    expect((await lines(base))[0].dataSize).toEqual({ kbEntries: 80 });
  });

  it("puts records written from this process into the same run, under the same rules", async () => {
    const debug = createDebugCollector({ parse: parseRecord, dir: tmp(), header: () => ({ commit: "abc123", dirty: false }), now: () => NOW });
    const port = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: 1 }, hub: { url: "http://127.0.0.1:1" }, debug }));
    const base = `http://127.0.0.1:${port}/__debug`;
    await send(base, [record]);
    debug.add([
      { ...record, src: "hub" },
      { ...record, src: "hub", text: "a message" },
    ]);
    const [, ...records] = await lines(base);
    expect(records).toEqual([record, { ...record, src: "hub" }]);
  });

  it("serves the run as a page and as text, only to this machine's own names", async () => {
    const debug = createDebugCollector({ parse: parseRecord, render: renderReport, dir: tmp(), header: () => ({ commit: "abc123" }), now: () => NOW });
    const port = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: 1 }, hub: { url: "http://127.0.0.1:1" }, debug }));
    const base = `http://127.0.0.1:${port}/__debug`;
    await send(base, [record]);
    const page = await fetch(`${base}/page`);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain("abc123");
    expect(await (await fetch(`${base}/report`)).text()).toContain("abc123");
    expect((await fetch(`${base}/page`, { headers: { origin: "https://example.com" } })).status).toBe(403);
  });

  it("names the build the header source gives instead of the slot's dev server", async () => {
    const base = await front(tmp(), [], { commit: "0ld", dirty: false, build: "static-export", conditions: ["scripted-model"] });
    await send(base, [record]);
    const [header] = await lines(base);
    expect(header).toMatchObject({ commit: "0ld", build: "static-export", conditions: ["scripted-model"] });
  });

  it("answers only this machine's own pages", async () => {
    const base = await front(tmp());
    expect((await send(base, [record], { origin: "https://example.com" })).status).toBe(403);
    expect((await fetch(`${base}/run`)).status).toBe(404);
  });

  it("removes runs older than 7 days and all but the last 20 when a new run starts", async () => {
    const dir = tmp();
    const old = (name: string, ageDays: number) => {
      fs.writeFileSync(path.join(dir, name), "{}\n");
      const at = new Date(NOW - ageDays * 86_400_000);
      fs.utimesSync(path.join(dir, name), at, at);
    };
    old("expired.jsonl", 8);
    for (let i = 0; i < 25; i++) old(`recent-${i}.jsonl`, i / 100);
    await send(await front(dir), [record]);
    const left = fs.readdirSync(dir);
    expect(left).toHaveLength(20);
    expect(left).not.toContain("expired.jsonl");
    expect(left).toContain("recent-18.jsonl");
    expect(left).not.toContain("recent-19.jsonl");
  });

  it("keeps the run file of another process that is still running", async () => {
    const dir = tmp();
    const theirs = `2030-01-01T00-00-00-000Z-${process.ppid}.jsonl`;
    fs.writeFileSync(path.join(dir, theirs), "{}\n");
    const at = new Date(NOW - 8 * 86_400_000);
    fs.utimesSync(path.join(dir, theirs), at, at);
    await send(await front(dir), [record]);
    expect(fs.readdirSync(dir)).toContain(theirs);
  });

  it("answers 404 for a removed run file, and starts it again with a header, private, saying records were lost", async () => {
    const dir = tmp();
    const base = await front(dir);
    await send(base, [record]);
    const [file] = fs.readdirSync(dir);
    fs.rmSync(path.join(dir, file!));
    expect((await fetch(`${base}/run`)).status).toBe(404);
    await send(base, [record]);
    const [header, ...records] = await lines(base);
    expect(header).toMatchObject({ v: 1, commit: "abc123" });
    expect(records.map((r) => r.name)).toEqual(["recorder.dropped", "request"]);
    expect(fs.statSync(path.join(dir, file!)).mode & 0o777 & ~0o600).toBe(0);
  });

  it("says once that a full run dropped records, and takes no more", async () => {
    const debug = createDebugCollector({ parse: parseRecord, dir: tmp(), header: () => ({}), now: () => NOW });
    const port = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: 1 }, hub: { url: "http://127.0.0.1:1" }, debug }));
    const base = `http://127.0.0.1:${port}/__debug`;
    const big = { ...record, ids: { thread: "t".repeat(80), msg: "m".repeat(80), item: "i".repeat(80) } };
    for (let i = 0; i < 22; i++) debug.add(Array.from({ length: 3000 }, () => big));
    expect((await send(base, [record])).status).toBe(507);
    debug.add([record]);
    const [, ...records] = await lines(base);
    expect(records.filter((r) => r.name === "recorder.dropped")).toHaveLength(1);
    expect(records.at(-1).name).toBe("recorder.dropped");
  });
});
