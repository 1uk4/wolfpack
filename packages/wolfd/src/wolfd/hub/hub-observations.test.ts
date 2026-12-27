/** F7-8: the wolf side of observations.flush: pooled observations tagged for one item go to the hub, the rest stay. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { flushWorkObservations } from "./hub-observations.js";

let server: Server | undefined;
const tmp: string[] = [];
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

function den(lines: object[]): string {
  const d = mkdtempSync(join(tmpdir(), "wolfd-obs-"));
  tmp.push(d);
  mkdirSync(join(d, ".memory", "pool"), { recursive: true });
  writeFileSync(join(d, ".memory", "pool", "observations.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return d;
}
const line = (content: string, work?: string) => ({
  timestamp: "2026-12-01T10:00:00.000Z",
  recordedAt: "2026-12-01T10:00:01.000Z",
  content,
  ...(work ? { work } : {}),
});

async function hub(status = 200) {
  const seen: { url: string; auth: string; body: { observations: { id: string; content: string; work: string }[]; pending?: number } }[] = [];
  server = createServer((req, res) => {
    let buf = "";
    req.on("data", (d) => (buf += d));
    req.on("end", () => {
      seen.push({ url: req.url ?? "", auth: String(req.headers.authorization), body: JSON.parse(buf) });
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(status === 200 ? { accepted: 1, duplicates: 0, dropped: 0, stored: 1 } : { code: "forbidden", message: "no", retryable: false }));
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { target: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "tok" }, seen };
}

describe("flushWorkObservations", () => {
  it("pushes only the observations tagged for the item, as the named wolf, and reports nothing pending", async () => {
    const h = await hub();
    const d = den([line("saw a", "work-demo-aaaa111"), line("saw b", "work-demo-bbbb222"), line("untagged"), line("saw c", "work-demo-aaaa111")]);
    const r = await flushWorkObservations({ den: d, workId: "work-demo-aaaa111", wolf: "alpha", target: h.target });
    expect(r).toEqual({ pushed: 2, pending: 0 });
    expect(h.seen).toHaveLength(1);
    expect(h.seen[0]!.url).toBe("/v1/work/work-demo-aaaa111/observations?wolf=alpha");
    expect(h.seen[0]!.auth).toBe("Bearer tok");
    expect(h.seen[0]!.body.observations.map((o) => [o.content, o.work])).toEqual([
      ["saw a", "work-demo-aaaa111"],
      ["saw c", "work-demo-aaaa111"],
    ]);
    expect(new Set(h.seen[0]!.body.observations.map((o) => o.id)).size).toBe(2);
  });

  it("sends nothing when the pool holds none for the item", async () => {
    const h = await hub();
    const r = await flushWorkObservations({ den: den([line("untagged")]), workId: "work-demo-aaaa111", wolf: "alpha", target: h.target });
    expect(r).toEqual({ pushed: 0, pending: 0 });
    expect(h.seen).toHaveLength(0);
  });

  it("fails when the hub refuses, so the command answers a failure and nothing is reported pushed", async () => {
    const h = await hub(403);
    await expect(
      flushWorkObservations({ den: den([line("saw a", "work-demo-aaaa111")]), workId: "work-demo-aaaa111", wolf: "alpha", target: h.target }),
    ).rejects.toThrow();
  });
});
