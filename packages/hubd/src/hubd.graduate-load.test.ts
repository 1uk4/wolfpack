/** Graduating a big feature on a big work ledger must not re-read the whole ledger once per archived child (it froze hubd's loop). */
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ ledger: 0 }));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const wrapped = (p: unknown, ...rest: unknown[]) => {
    if (typeof p === "string" && p.endsWith("work-events.jsonl")) reads.ledger++;
    return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
  };
  return { ...real, default: { ...real, readFileSync: wrapped }, readFileSync: wrapped };
});

import { workFoldCount } from "@wolfpack/kb/client";
import { createHubServer, type HubServer } from "./server.js";
import { OP, OP_TOKEN, seedTokens } from "./testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

it("graduate-direct of a 12-task feature on a 10k-event ledger reads the ledger file at most once, folds it about once per append and archives everything", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-grad-load-"));
  tmp.push(dataDir);
  seedTokens(dataDir, ["hA"]);
  const hub = await createHubServer({ dataDir });
  servers.push(hub);
  const reg = (p: string, b: unknown) => fetch(hub.url + p, { method: "POST", headers: { "Content-Type": "application/json", ...OP }, body: JSON.stringify(b) });
  await reg("/v1/registry/domains", { name: "personal" });
  await reg("/v1/registry/hosts", { name: "hA" });
  await reg("/v1/registry/wolves", { name: "wa", host: "hA", domains: ["personal"] });
  const work = (method: string, path: string, body?: unknown) =>
    fetch(`${hub.url}/v1/workapi/work${path}`, { method, headers: { "X-API-Key": OP_TOKEN, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const create = async (b: object) => ((await (await work("POST", "", { domain: "personal", assignee: "wa", body: "x", ...b })).json()) as { id: string }).id;
  const feature = await create({ kind: "feature", title: "F" });
  const tasks: string[] = [];
  for (let i = 0; i < 12; i++) tasks.push(await create({ kind: "task", title: `T${i}`, partOf: feature, successCriteria: "ok" }));

  const ledger = join(dataDir, "ledger", "work-events.jsonl");
  const filler = Array.from({ length: 10000 }, (_, i) => JSON.stringify({ type: "work.noted", id: tasks[0], at: "2026-11-01T00:00:00.000Z", text: `n${i}` })).join("\n") + "\n";
  appendFileSync(ledger, filler);
  await work("GET", `/${feature}`); // warm the read cache after the foreign append

  const before = readFileSync(ledger, "utf-8").split("\n").length;
  reads.ledger = 0;
  const folds0 = workFoldCount();
  const res = await fetch(`${hub.url}/v1/work/${feature}/graduate-direct`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${OP_TOKEN}` },
    body: JSON.stringify({ contributions: [{ id: "t1", title: "T", summary: "s", body: "Body", initiative: false, history: [] }], via: "work" }),
  });
  expect(res.status).toBe(200);
  const used = reads.ledger;
  const foldsUsed = workFoldCount() - folds0;

  const appended = readFileSync(ledger, "utf-8").split("\n").slice(before - 1).filter(Boolean).map((l) => JSON.parse(l) as { type: string; id: string; to?: string });
  const archived = appended.filter((e) => e.type === "work.staged" && e.to === "archived").map((e) => e.id);
  expect(archived.sort()).toEqual([feature, ...tasks].sort());
  for (const id of [feature, ...tasks]) {
    const st = ((await (await work("GET", `/${id}`)).json()) as { item: { stage: string } }).item.stage;
    expect(st).toBe("archived");
  }
  expect(used).toBeLessThanOrEqual(1);
  // The loop is blocked by one full fold of the ledger per load: reads between two appends must share one (was 58 folds, now one per append).
  expect(foldsUsed).toBeLessThanOrEqual(17);
}, 60000);
