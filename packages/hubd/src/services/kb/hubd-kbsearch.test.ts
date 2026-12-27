/** POST /v1/kb/search: vector ranked, scoped to what the caller may read, limit capped. Embeddings are faked at the Ollama boundary. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHubServer, type HubServer } from "../../server.js";
import { bearer, mintOperatorToken, registerWolfOnHost } from "../../testing/tokens.js";
import { hubRoots } from "../../ports/layout.js";
import { packSeeder } from "../../testing/pack-seed.js";

const dataDir = mkdtempSync(join(tmpdir(), "hubd-kbsearch-"));
let hub: HubServer;
let cast: { operator: Record<string, string>; wolves: Record<string, Record<string, string>> };

// Fake embedding: 3 dims from keywords, so the vector ranking is predictable (and differs from a pure word-overlap ranking).
const vecOf = (t: string): number[] => [/pasta|noodle/i.test(t) ? 1 : 0, /pizza|dough/i.test(t) ? 1 : 0, 0.3];
const fakeFetch = (async (_u: unknown, init?: { body?: string }) => {
  const { input } = JSON.parse(init!.body!) as { input: string[] };
  return Response.json({ embeddings: input.map(vecOf) });
}) as unknown as typeof fetch;

function seed(domain: string, id: string, title: string, summary: string, body: string) {
  const dir = join(hubRoots(dataDir).kbBase, "domains", domain, "entries");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.md`), `---\nid: ${id}\ntitle: "${title}"\nsummary: "${summary}"\ndomain: ${domain}\n---\n\n${body}\n`);
}

beforeAll(async () => {
  seed("wolfpack", "kb-wolfpack-aaaaaaa", "Dough rest", "Resting dough overnight", "Dough needs a long rest.");
  seed("wolfpack", "kb-wolfpack-bbbbbbb", "Noodle water", "Salting noodle water", "Noodle water should be salty.");
  for (let i = 0; i < 8; i++) seed("wolfpack", `kb-wolfpack-ccccc0${i}`, `Pasta shape ${i}`, `Shape ${i}`, `A pasta shape ${i}.`);
  seed("wolfpack", "kb-wolfpack-anchor1", "Dough initiative", "Initiative page", "Dough work.");
  const af = join(hubRoots(dataDir).kbBase, "domains", "wolfpack", "entries", "kb-wolfpack-anchor1.md");
  writeFileSync(af, readFileSync(af, "utf8").replace("domain: wolfpack", "domain: wolfpack\nanchor: work-wolfpack-AbC1234"));
  seed("other", "kb-other-ddddddd", "Other pizza", "Not for this wolf", "Pizza dough elsewhere.");
  hub = await createHubServer({ dataDir, ollama: { url: "http://ollama.invalid", fetch: fakeFetch, model: "m" } });
  const operator = bearer(mintOperatorToken(hub.dataDir));
  for (const name of ["wolfpack", "other"]) await packSeeder(hub.url, operator).workspace(name);
  cast = { operator, wolves: { w1: await registerWolfOnHost(hub, operator, "w1", "h-w1", { domains: ["wolfpack"] }) } };
});
afterAll(async () => {
  await hub.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const search = (body: unknown, h: Record<string, string>) =>
  fetch(`${hub.url}/v1/kb/search`, { method: "POST", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify(body) });

describe("POST /v1/kb/search", () => {
  it("answers ranked hits {id, workspace, title, summary, score} with source hub", async () => {
    const res = await search({ query: "pizza dough", workspace: "wolfpack" }, cast.operator);
    expect(res.status).toBe(200);
    const out = (await res.json()) as { hits: Record<string, unknown>[]; source: string };
    expect(out.source).toBe("hub");
    expect(out.hits[0]).toEqual({
      id: "kb-wolfpack-aaaaaaa",
      workspace: "wolfpack",
      title: "Dough rest",
      summary: "Resting dough overnight",
      score: expect.any(Number),
    });
    expect(out.hits[0]!.score as number).toBeGreaterThan(out.hits[out.hits.length - 1]!.score as number);
  });

  it("defaults the limit to 5, honours a smaller one and refuses one above 50", async () => {
    const dflt = (await (await search({ query: "pasta" }, cast.operator)).json()) as { hits: unknown[] };
    expect(dflt.hits).toHaveLength(5);
    const two = (await (await search({ query: "pasta", limit: 2 }, cast.operator)).json()) as { hits: unknown[] };
    expect(two.hits).toHaveLength(2);
    expect((await search({ query: "pasta", limit: 51 }, cast.operator)).status).toBe(400);
    expect((await search({ query: "" }, cast.operator)).status).toBe(400);
  });

  it("returns only what the caller may read: a worker never sees an unsubscribed workspace and gets 403 naming it", async () => {
    const all = (await (await search({ query: "pizza dough", limit: 50 }, cast.wolves.w1)).json()) as { hits: { workspace: string }[] };
    expect(all.hits.length).toBeGreaterThan(0);
    expect(all.hits.every((h) => h.workspace === "wolfpack")).toBe(true);
    expect((await search({ query: "pizza", workspace: "other" }, cast.wolves.w1)).status).toBe(403);
    const op = (await (await search({ query: "pizza dough", workspace: "other" }, cast.operator)).json()) as { hits: { workspace: string }[] };
    expect(op.hits.map((h) => h.workspace)).toEqual(["other"]);
  });

  it("returns anchored (initiative) pages unless excludeAnchored is set", async () => {
    const ids = async (extra: object) =>
      (
        (await (await search({ query: "pizza dough", workspace: "wolfpack", limit: 50, ...extra }, cast.operator)).json()) as { hits: { id: string }[] }
      ).hits.map((h) => h.id);
    expect(await ids({})).toContain("kb-wolfpack-anchor1");
    expect(await ids({ excludeAnchored: true })).not.toContain("kb-wolfpack-anchor1");
    expect(await ids({ excludeAnchored: true })).toContain("kb-wolfpack-aaaaaaa");
  });

  it("needs a token", async () => {
    expect((await search({ query: "pizza" }, {})).status).toBe(401);
  });

  it("leaves retired entries out by default and returns them marked retired with includeRetired", async () => {
    const dir = join(hubRoots(dataDir).kbBase, "domains", "wolfpack", "retired");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "kb-wolfpack-rrrrrrr.md"),
      '---\nid: kb-wolfpack-rrrrrrr\ntitle: "Old dough notes"\nsummary: "Retired dough notes"\nstatus: retired\nretiredAt: 2026-12-01T00:00:00.000Z\nreason: "user deleted"\n---\n\nDough, long retired.\n',
    );
    const hits = async (extra: object) =>
      (
        (await (await search({ query: "pizza dough", workspace: "wolfpack", limit: 50, ...extra }, cast.operator)).json()) as {
          hits: { id: string; status?: string; summary: string }[];
        }
      ).hits;
    expect((await hits({})).map((h) => h.id)).not.toContain("kb-wolfpack-rrrrrrr");
    const all = await hits({ includeRetired: true });
    expect(all.find((h) => h.id === "kb-wolfpack-rrrrrrr")).toMatchObject({ status: "retired", summary: "Retired dough notes" });
    expect(all.find((h) => h.id === "kb-wolfpack-aaaaaaa")!.status).toBeUndefined();
  });

  it("with includeRetired a live entry wins over a retired copy of the same id, and excludeAnchored also drops retired anchored pages", async () => {
    const dir = join(hubRoots(dataDir).kbBase, "domains", "wolfpack", "retired");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "kb-wolfpack-aaaaaaa.md"), '---\ntitle: "Dough rest OLD"\nsummary: "stale copy"\nstatus: retired\n---\n\nDough.\n');
    writeFileSync(
      join(dir, "kb-wolfpack-rranch1.md"),
      '---\ntitle: "Old dough initiative"\nsummary: "retired anchored"\nanchor: work-wolfpack-OlD1234\nstatus: retired\n---\n\nDough.\n',
    );
    const hits = async (extra: object) =>
      (
        (await (await search({ query: "pizza dough", workspace: "wolfpack", limit: 50, includeRetired: true, ...extra }, cast.operator)).json()) as {
          hits: { id: string; title: string; status?: string }[];
        }
      ).hits;
    const all = await hits({});
    expect(all.filter((h) => h.id === "kb-wolfpack-aaaaaaa")).toEqual([expect.objectContaining({ title: "Dough rest" })]);
    expect(all.map((h) => h.id)).toContain("kb-wolfpack-rranch1");
    expect((await hits({ excludeAnchored: true })).map((h) => h.id)).not.toContain("kb-wolfpack-rranch1");
  });
});
