/** GET /v1/kb/usage/:domain: counters joined with ledger dates, never-read entries as zeros, section sums over nested sections. */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendLedger, writeSections } from "@wolfpack/kb-curate/librarian";
import { workLedgerFile } from "@wolfpack/kb-store/shared";
import { ev } from "@wolfpack/kb-store/shared";
import { createHubServer, type HubServer } from "../../server.js";
import { hubRoots } from "../../ports/layout.js";
import { bearer, mintWorkerToken, OP, registerWolfOnHost, seedTokens } from "../../testing/tokens.js";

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
  for (const id of ["kb-alpha-a", "kb-alpha-b", "kb-alpha-c", "kb-alpha-d"]) writeFileSync(join(ents, `${id}.md`), `---\nid: ${id}\ntitle: "${id}"\n---\nx\n`);
  const sec = (id: string, parent: string | null, entryIds: string[], domain: string | null = "alpha") => ({
    id,
    title: `T-${id}`,
    parent,
    ...(domain ? { domain } : {}),
    summary: "",
    entryIds,
  });
  // s-root has no domain (a cross-domain parent): the walk must not stop there.
  writeSections(roots, [
    sec("s-root", null, [], null),
    sec("s-top", "s-root", ["kb-alpha-c"], null),
    sec("s-kid", "s-top", ["kb-alpha-a", "kb-alpha-b"]),
  ] as never);
  const w = (entryId: string, action: "create" | "merge", at: string) => ({ ...ev.entryWritten(entryId, entryId, action), at });
  const WORK = "work-alpha-AAAAAAA",
    WORK2 = "work-alpha-BBBBBBB";
  const dec = (entryId: string, topic: string) => ev.decision({ from: "w1", denTopicId: topic, hash: "h", outcome: "merge", entryId });
  appendLedger(roots, [
    w("kb-alpha-a", "create", "2026-11-05T00:00:00.000Z"),
    w("kb-alpha-a", "create", "2026-11-01T00:00:00.000Z"),
    w("kb-alpha-a", "merge", "2026-12-01T00:00:00.000Z"),
    dec("kb-alpha-a", WORK),
    dec("kb-alpha-a", `${WORK2}~split-x`),
    dec("kb-alpha-b", "topic-not-a-work"),
  ]);
  mkdirSync(dirname(workLedgerFile(roots)), { recursive: true });
  const wk = (id: string, title: string) => ({ type: "work.created", id, at: "2026-10-01 10:00", kind: "task", domain: "alpha", title, assignee: "owner" });
  appendFileSync(
    workLedgerFile(roots),
    [
      wk(WORK, "One"),
      wk(WORK2, "Two"),
      { type: "work.graduated", id: WORK, at: "2026-11-20 09:00" },
      { type: "work.graduated", id: WORK2, at: "2026-11-10 09:00" },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n") + "\n",
  );
  mkdirSync(join(dir, "ledger"), { recursive: true });
  writeFileSync(
    join(dir, "ledger", "kb-usage.json"),
    JSON.stringify({
      v: 1,
      entries: {
        "kb-alpha-a": {
          domain: "alpha",
          reads: 3,
          days: { [String(Math.floor(Date.now() / 86_400_000))]: 2, "1": 1 },
          hits: 2,
          first: 10,
          last: 30,
          wolves: { w: 3 },
          kinds: { home: 3 },
        },
      },
      domains: { alpha: { map: 4, search: 5 } },
    }),
  );
  const hub = await createHubServer({ dataDir: dir, kbPollMs: 0, kbSettleMs: -1 });
  servers.push(hub);
  return { dir, roots, hub, get: (p: string, h: Record<string, string> = OP) => fetch(hub.url + p, { headers: h }) };
}

describe("GET /v1/kb/usage/:domain", () => {
  it("lists never-read entries as zeros, joins ledger and graduation dates and sums nested sections", async () => {
    const { get } = await setup();
    const r = await get("/v1/kb/usage/alpha");
    expect(r.status, await r.clone().text()).toBe(200);
    const j = (await r.json()) as any;
    expect(j.map).toBe(4);
    expect(j.search).toBe(5);
    const a = j.entries.find((e: any) => e.id === "kb-alpha-a");
    expect(a.title).toBe("kb-alpha-a");
    // earliest create wins; latest write is the promotion; the earliest graduated work item that touched it is the join
    expect(a).toMatchObject({
      reads: 3,
      reads30d: 2,
      hits: 2,
      first: 10,
      last: 30,
      sectionId: "s-kid",
      created: "2026-11-01T00:00:00.000Z",
      promoted: "2026-12-01T00:00:00.000Z",
      graduated: "2026-11-10",
      graduatedFrom: "work-alpha-BBBBBBB",
    });
    expect(j.entries.find((e: any) => e.id === "kb-alpha-b")).toMatchObject({
      reads: 0,
      reads30d: 0,
      hits: 0,
      last: null,
      created: null,
      promoted: null,
      graduated: null,
      graduatedFrom: null,
    });
    const sec = (id: string) => j.sections.find((s: any) => s.id === id);
    expect(sec("s-kid")).toMatchObject({
      entries: 2,
      reads: 3,
      reads30d: 2,
      neverRead: 1,
      neverReadShare: 0.5,
      lastRead: 30,
      lastPromoted: "2026-12-01T00:00:00.000Z",
      lastGraduated: "2026-11-10",
    });
    // s-top and s-root carry no domain: the walk still reaches them
    expect(sec("s-top")).toMatchObject({ entries: 3, reads: 3, reads30d: 2, hits: 2, neverRead: 2, lastRead: 30 });
    expect(sec("s-root")).toMatchObject({ entries: 3, reads: 3 });
  });

  it("lists an unplaced entry with sectionId null and keeps it out of every section sum", async () => {
    const { get } = await setup();
    const j = (await (await get("/v1/kb/usage/alpha")).json()) as any;
    expect(j.entries.find((e: any) => e.id === "kb-alpha-d")).toMatchObject({ sectionId: null, reads: 0 });
    expect(j.sections.find((s: any) => s.id === "s-root").entries).toBe(3);
  });

  it("shows a ledger append made between two requests in the second", async () => {
    const { get, roots } = await setup();
    const first = (await (await get("/v1/kb/usage/alpha")).json()) as any;
    expect(first.entries.find((e: any) => e.id === "kb-alpha-b").created).toBeNull();
    appendLedger(roots, [{ ...ev.entryWritten("kb-alpha-b", "kb-alpha-b", "create"), at: "2026-12-05T00:00:00.000Z" }]);
    const second = (await (await get("/v1/kb/usage/alpha")).json()) as any;
    expect(second.entries.find((e: any) => e.id === "kb-alpha-b")).toMatchObject({ created: "2026-12-05T00:00:00.000Z", promoted: "2026-12-05T00:00:00.000Z" });
  });

  it("answers 404 for an unknown domain and 403 to a worker token, also on a domain the wolf is subscribed to", async () => {
    const { dir, hub, get } = await setup();
    expect((await get("/v1/kb/usage/nope")).status).toBe(404);
    expect((await get("/v1/kb/usage/alpha", bearer(mintWorkerToken(dir, "h1")))).status).toBe(403);
    const wolf = await registerWolfOnHost(hub, OP, "w1", "h1", { domains: ["alpha"] });
    expect((await get("/v1/kb/usage/alpha", wolf)).status).toBe(403);
  });
});
