/** GET /v1/kb/usage/:domain: counters joined with ledger dates, never-read entries as zeros, section sums over nested sections. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendLedger, writeSections } from "@wolfpack/kb/librarian";
import { ev } from "@wolfpack/kb/shared";
import { createHubServer, type HubServer } from "./server.js";
import { hubRoots } from "./layout.js";
import { bearer, mintWorkerToken, OP, seedTokens } from "./testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-kbusage-"));
  tmp.push(dir);
  seedTokens(dir, ["h1"]);
  const roots = hubRoots(dir);
  const ents = join(roots.kbBase, "domains", "alpha", "entries");
  mkdirSync(ents, { recursive: true });
  for (const id of ["kb-alpha-a", "kb-alpha-b", "kb-alpha-c"]) writeFileSync(join(ents, `${id}.md`), `---\nid: ${id}\ntitle: "${id}"\n---\nx\n`);
  const sec = (id: string, parent: string | null, entryIds: string[]) => ({ id, title: `T-${id}`, parent, domain: "alpha", summary: "", entryIds });
  writeSections(roots, [sec("s-top", null, ["kb-alpha-c"]), sec("s-kid", "s-top", ["kb-alpha-a", "kb-alpha-b"])] as never);
  const w = (entryId: string, action: "create" | "merge", at: string) => ({ ...ev.entryWritten(entryId, entryId, action), at });
  appendLedger(roots, [w("kb-alpha-a", "create", "2026-11-01T00:00:00.000Z"), w("kb-alpha-a", "merge", "2026-12-01T00:00:00.000Z")]);
  mkdirSync(join(dir, "ledger"), { recursive: true });
  writeFileSync(join(dir, "ledger", "kb-usage.json"), JSON.stringify({ v: 1, entries: { "kb-alpha-a": { domain: "alpha", reads: 3, hits: 2, first: 10, last: 30, wolves: { w: 3 }, kinds: { home: 3 } } }, domains: { alpha: { map: 4, search: 5 } } }));
  const hub = await createHubServer({ dataDir: dir, kbPollMs: 0, kbSettleMs: -1 });
  servers.push(hub);
  return { dir, get: (p: string, h: Record<string, string> = OP) => fetch(hub.url + p, { headers: h }) };
}

describe("GET /v1/kb/usage/:domain", () => {
  it("lists never-read entries as zeros, joins ledger dates and sums nested sections", async () => {
    const { get } = await setup();
    const r = await get("/v1/kb/usage/alpha");
    expect(r.status, await r.clone().text()).toBe(200);
    const j = await r.json() as any;
    expect(j.map).toBe(4); expect(j.search).toBe(5);
    const a = j.entries.find((e: any) => e.id === "kb-alpha-a");
    expect(a).toMatchObject({ reads: 3, hits: 2, first: 10, last: 30, sectionId: "s-kid", created: "2026-11-01T00:00:00.000Z", promoted: "2026-12-01T00:00:00.000Z", graduated: null });
    expect(j.entries.find((e: any) => e.id === "kb-alpha-b")).toMatchObject({ reads: 0, hits: 0, last: null, created: null, promoted: null });
    const top = j.sections.find((s: any) => s.id === "s-top"), kid = j.sections.find((s: any) => s.id === "s-kid");
    expect(kid).toMatchObject({ entries: 2, reads: 3, neverRead: 1, neverReadShare: 0.5, lastRead: 30, lastPromoted: "2026-12-01T00:00:00.000Z" });
    expect(top).toMatchObject({ entries: 3, reads: 3, hits: 2, neverRead: 2, lastRead: 30 });
  });

  it("answers 404 for an unknown domain and refuses a worker token", async () => {
    const { dir, get } = await setup();
    expect((await get("/v1/kb/usage/nope")).status).toBe(404);
    expect((await get("/v1/kb/usage/alpha", bearer(mintWorkerToken(dir, "h1")))).status).toBeGreaterThanOrEqual(401);
  });
});
