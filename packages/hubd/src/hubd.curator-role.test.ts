/** Curator intake re-check of the contribute role, and decision receipts for crawl items (work-wolfpack-IpSnn6G). */
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { contentHash } from "@wolfpack/kb/shared";
import { createHubServer, type HubServer } from "./server.js";
import { OP, seedTokens, workerTokenFor } from "./testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const engine = {
  call: async (step: string, schema: { parse: (v: unknown) => unknown }) => {
    if (step === "classifyToSection") return schema.parse({ section: "NEW", confidence: "low" });
    if (step === "matchSubject") return schema.parse({ match: "new", reason: "different" });
    return schema.parse({ title: "Topic", kind: { type: "fact" }, summary: "s", detail: "d", confidence: "high", facets: {}, properties: {}, proposedRelations: [] });
  },
  usage: { summarize: () => ({}) },
} as unknown as Engine;
const embedder = { embed: async () => [1, 0, 0], shouldCompact: () => false, compact: () => 0 } as any;

async function start() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-role-cur-"));
  tmp.push(dir);
  seedTokens(dir, ["box"]);
  const hub = await createHubServer({ dataDir: dir, port: 0, curator: { enabled: true, pollMs: 0, createEngine: () => engine, getEmbedder: () => embedder } });
  servers.push(hub);
  const post = (path: string, body: unknown) => fetch(hub.url + path, { method: "POST", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await post("/v1/registry/domains", { name: "wp" });
  await post("/v1/registry/domains", { name: "other" });
  await post("/v1/registry/hosts", { name: "box" });
  await post("/v1/registry/wolves", { name: "alpha", host: "box", domains: ["wp"] });
  const submit = (n: number, as: Record<string, string> = { Authorization: `Bearer ${workerTokenFor("box").replace(/^Bearer /, "")}` }) =>
    fetch(`${hub.url}/v1/contributions`, {
      method: "POST",
      headers: { ...as, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "alpha", denTopicId: `topic-${n}`, change: "create", contentHash: contentHash(`# T${n}\n\nbody ${n}`), prevHash: null, domainHint: "wp", summary: "A summary", submitted: "2026-10-01 12:00", body: `# T${n}\n\nbody ${n}`, origin: "crawl", sourcePath: "/s" }),
    });
  return { hub, dir, post, submit };
}
const receipts = (dir: string) => {
  const d = join(dir, "kb", "ops", "receipts", "alpha");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".md")).map((f) => readFileSync(join(d, f), "utf8")) : [];
};

describe("curator intake", () => {
  it("parks a crawl item whose wolf lost the role between submit and intake, with a reason, and keeps it", async () => {
    const { hub, dir, submit } = await start();
    expect((await submit(1)).status).toBe(201);
    const patch = await fetch(`${hub.url}/v1/registry/wolves/alpha`, { method: "PATCH", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify({ domains: ["other"] }) });
    expect(patch.status).toBe(200);
    const run = await hub.runCuratorOnce();
    expect(run).toMatchObject({ parked: 1, created: 0 });
    const parked = join(dir, "kb", "ops", "parked", "alpha");
    expect(readdirSync(parked).filter((f) => f.endsWith(".md"))).toHaveLength(1);
    const [r] = receipts(dir);
    expect(r).toMatch(/^decision: parked$/m);
    expect(r).toMatch(/^reason: wolf "alpha" has no contribute role on workspace "wp"$/m);
  });

  it("parks an item whose wolf was left with no domains at all", async () => {
    const { hub, dir, submit } = await start();
    await submit(3);
    await fetch(`${hub.url}/v1/registry/wolves/alpha`, { method: "PATCH", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify({ domains: [] }) });
    expect(await hub.runCuratorOnce()).toMatchObject({ parked: 1, created: 0 });
    expect(readdirSync(join(dir, "kb", "ops", "parked", "alpha")).filter((f) => f.endsWith(".md"))).toHaveLength(1);
  });

  it("an operator-submitted item passes at submit and at intake, even when the lane's wolf has no role", async () => {
    const { hub, dir, submit } = await start();
    await fetch(`${hub.url}/v1/registry/wolves/alpha`, { method: "PATCH", headers: { ...OP, "Content-Type": "application/json" }, body: JSON.stringify({ domains: ["other"] }) });
    expect((await submit(4, OP)).status).toBe(201);
    expect(await hub.runCuratorOnce()).toMatchObject({ created: 1, parked: 0 });
    expect(receipts(dir)[0]).toMatch(/^decision: create$/m);
  });

  it("a crawl item with the role is created and yields a receipt with the decision and target id", async () => {
    const { hub, dir, submit } = await start();
    await submit(2);
    const run = await hub.runCuratorOnce();
    expect(run).toMatchObject({ processed: 1, created: 1 });
    const [r] = receipts(dir);
    expect(r).toMatch(/^decision: create$/m);
    expect(r).toMatch(/^target_id: kb-wp-[0-9A-Za-z]{7}$/m);
  });
});
