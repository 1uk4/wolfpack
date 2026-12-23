/** kbSearch: hub first, the mirror's lexical search only when the hub cannot be reached (never on a 4xx answer). A test hub is a local http server. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kbSearch } from "./search.js";

const base = mkdtempSync(join(tmpdir(), "kb-search-"));
const roots = { kbBase: join(base, "kb"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
const HUB_HIT = { id: "kb-wolfpack-hub0001", workspace: "wolfpack", title: "From the hub", summary: "vector ranked", score: 0.9 };

let server: Server;
let status = 200;
let hang = false;
let lastBody: unknown;
let url = "";

beforeAll(async () => {
  mkdirSync(join(roots.kbBase, "domains", "wolfpack", "entries"), { recursive: true });
  writeFileSync(
    join(roots.kbBase, "domains", "wolfpack", "INDEX.md"),
    "# wolfpack\n\n- [[kb-wolfpack-AbC1234|KB sweep resilience]] — How the sweep recovers from outages.\n- [[kb-wolfpack-ZzZ9999|Dashboard view]] — The work graph dashboard.\n",
  );
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      lastBody = JSON.parse(raw);
      if (hang) return; // never answers
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(status === 200 ? { hits: [HUB_HIT], source: "hub" } : { code: "forbidden", message: "no", retryable: false }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(base, { recursive: true, force: true });
});

const req = { query: "sweep outages", workspace: "wolfpack", limit: 3 };

describe("kbSearch", () => {
  it("uses the hub's hits and posts the request as given", async () => {
    status = 200;
    hang = false;
    const r = await kbSearch(roots, { baseUrl: url, token: "t" }, req);
    expect(r).toEqual({ hits: [HUB_HIT], source: "hub" });
    expect(lastBody).toEqual({ query: "sweep outages", workspace: "wolfpack", limit: 3 });
  });

  it("falls back to the mirror's lexical hits, same shape, when the connection is refused", async () => {
    const r = await kbSearch(roots, { baseUrl: "http://127.0.0.1:1" }, req);
    expect(r.source).toBe("mirror");
    expect(r.hits).toEqual([
      {
        id: "kb-wolfpack-AbC1234",
        workspace: "wolfpack",
        title: "KB sweep resilience",
        summary: "How the sweep recovers from outages.",
        score: expect.any(Number),
      },
    ]);
  });

  it("falls back to the mirror when the hub does not answer in time", async () => {
    hang = true;
    const r = await kbSearch(roots, { baseUrl: url, timeoutMs: 100 }, req);
    expect(r.source).toBe("mirror");
    expect(r.hits[0]!.id).toBe("kb-wolfpack-AbC1234");
  });

  it("falls back to the mirror on a 5xx answer", async () => {
    hang = false;
    status = 503;
    expect((await kbSearch(roots, { baseUrl: url }, req)).source).toBe("mirror");
  });

  it("does NOT fall back on a 403 or 400 answer: the hub's refusal is thrown", async () => {
    hang = false;
    status = 403;
    await expect(kbSearch(roots, { baseUrl: url }, req)).rejects.toMatchObject({ status: 403 });
    status = 400;
    await expect(kbSearch(roots, { baseUrl: url }, req)).rejects.toMatchObject({ status: 400 });
  });

  it("mirror fallback leaves retired entries out by default and returns them marked retired with includeRetired, which the hub also receives", async () => {
    writeFileSync(
      join(roots.kbBase, "domains", "wolfpack", "RETIRED.md"),
      "# wolfpack — retired entries\n\n- [[kb-wolfpack-Rrr0001|Old sweep notes]] — Sweep notes from before the rewrite.\n",
    );
    const plain = await kbSearch(roots, { baseUrl: "http://127.0.0.1:1" }, req);
    expect(plain.hits.map((h) => h.id)).toEqual(["kb-wolfpack-AbC1234"]);
    const withRetired = await kbSearch(roots, { baseUrl: "http://127.0.0.1:1" }, { ...req, includeRetired: true });
    expect(withRetired.hits.map((h) => [h.id, h.status])).toEqual(
      expect.arrayContaining([
        ["kb-wolfpack-Rrr0001", "retired"],
        ["kb-wolfpack-AbC1234", undefined],
      ]),
    );
    status = 200;
    await kbSearch(roots, { baseUrl: url }, { ...req, includeRetired: true });
    expect(lastBody).toMatchObject({ includeRetired: true });
  });

  it("mirror: a live entry wins over a retired row with the same id, and excludeAnchored drops retired anchored pages", async () => {
    mkdirSync(join(roots.kbBase, "domains", "wolfpack", "retired"), { recursive: true });
    writeFileSync(
      join(roots.kbBase, "domains", "wolfpack", "retired", "kb-wolfpack-Rrr0002.md"),
      "---\ntitle: Old sweep initiative\nanchor: work-wolfpack-OlD1234\n---\nx",
    );
    writeFileSync(
      join(roots.kbBase, "domains", "wolfpack", "RETIRED.md"),
      "# r\n\n- [[kb-wolfpack-AbC1234|KB sweep resilience copy]] — sweep outages stale copy.\n- [[kb-wolfpack-Rrr0002|Old sweep initiative]] — sweep outages initiative.\n",
    );
    const hub = { baseUrl: "http://127.0.0.1:1" };
    const all = await kbSearch(roots, hub, { ...req, includeRetired: true });
    expect(all.hits.filter((h) => h.id === "kb-wolfpack-AbC1234")).toEqual([expect.objectContaining({ title: "KB sweep resilience" })]);
    expect(all.hits.map((h) => h.id)).toContain("kb-wolfpack-Rrr0002");
    expect((await kbSearch(roots, hub, { ...req, includeRetired: true, excludeAnchored: true })).hits.map((h) => h.id)).not.toContain("kb-wolfpack-Rrr0002");
  });

  it("searches the mirror alone when no hub is configured, across every workspace when none is named", async () => {
    mkdirSync(join(roots.kbBase, "domains", "personal"), { recursive: true });
    writeFileSync(
      join(roots.kbBase, "domains", "personal", "INDEX.md"),
      "# personal\n\n- [[kb-personal-Qqq1111|Sweep of the garage]] — Cleaning out the garage.\n",
    );
    const r = await kbSearch(roots, undefined, { query: "sweep" });
    expect(r.source).toBe("mirror");
    expect(r.hits.map((h) => h.workspace).sort()).toEqual(["personal", "wolfpack"]);
  });
});
