/** Hub work reads build state from the KB copy's work/*.md, with the hub's own ledger applied on top (work-wolfpack-MMeb8jJ). */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { workDir, workLedgerFile, type KbRoots } from "@wolfpack/kb-store/shared";
import { createWork } from "@wolfpack/kb-store/client";
import { createHubServer, type HubServer } from "../../server.js";
import { hubRoots } from "../../ports/layout.js";
import { listWorkItems, loadMergedWorkState, readWorkRecordFor } from "./work-reads.js";
import { OP, seedTokens, wolfCast } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const F = "work-wolfpack-AAAAAAA";
const T1 = "work-wolfpack-BBBBBBB";
const T2 = "work-wolfpack-CCCCCCC";
const P = "work-personal-DDDDDDD";

function md(
  id: string,
  domain: string,
  o: { kind?: string; title?: string; stage?: string; partOf?: string; body?: string; extra?: string[]; log?: string[] } = {},
): string {
  return [
    "---",
    `id: ${id}`,
    "nodeType: work",
    `kind: ${o.kind ?? "task"}`,
    `domain: ${domain}`,
    `title: "${o.title ?? id}"`,
    `stage: ${o.stage ?? "plan"}`,
    "assignee: owner",
    'successCriteria: "ok"',
    ...(o.partOf ? [`partOf: ${o.partOf}`] : []),
    ...(o.extra ?? []),
    "created: 2026-01-02",
    "updated: 2026-01-03",
    "---",
    "",
    `# ${o.title ?? id}`,
    "",
    o.body ?? "KB body text",
    "",
    ...(o.log ? ["## Log", "", ...o.log, ""] : []),
  ].join("\n");
}
function put(roots: KbRoots, domain: string, id: string, text: string): void {
  mkdirSync(workDir(roots, domain), { recursive: true });
  writeFileSync(join(workDir(roots, domain), `${id}.md`), text);
}
function ledger(roots: KbRoots, ...events: object[]): void {
  mkdirSync(dirname(workLedgerFile(roots)), { recursive: true });
  appendFileSync(workLedgerFile(roots), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
}
function rig(): KbRoots {
  const dir = mkdtempSync(join(tmpdir(), "hubd-wreads-"));
  tmp.push(dir);
  const roots = hubRoots(dir);
  put(roots, "wolfpack", F, md(F, "wolfpack", { kind: "feature", title: "Feat" }));
  put(roots, "wolfpack", T1, md(T1, "wolfpack", { partOf: F, title: "One", body: "Hello from the KB" }));
  put(roots, "wolfpack", T2, md(T2, "wolfpack", { partOf: F, title: "Two" }));
  put(roots, "personal", P, md(P, "personal", { title: "Mine" }));
  return roots;
}
const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id).sort();

describe("hub work reads from the KB copy", () => {
  it("lists KB-only items, filtered by domain", () => {
    const roots = rig();
    expect(ids(listWorkItems(roots, "wolfpack", false))).toEqual([F, T1, T2].sort());
    expect(ids(listWorkItems(roots, "personal", false))).toEqual([P]);
    expect(ids(listWorkItems(roots, "acme", false))).toEqual([]);
  });

  it("an old Inbox container (file or ledger) is not listed and its children read as top level", () => {
    const roots = rig();
    const INBOX = "work-wolfpack-IIIIIII";
    const LEDGER_INBOX = "work-wolfpack-JJJJJJJ";
    const LATE = "work-wolfpack-KKKKKKK";
    put(roots, "wolfpack", INBOX, md(INBOX, "wolfpack", { kind: "feature", title: "Inbox", extra: ["container: true"] }));
    put(roots, "wolfpack", "work-wolfpack-LLLLLLL", md("work-wolfpack-LLLLLLL", "wolfpack", { partOf: INBOX, title: "Stray" }));
    ledger(
      roots,
      {
        type: "work.created",
        id: LEDGER_INBOX,
        at: "2026-02-01 10:00",
        kind: "feature",
        domain: "wolfpack",
        title: "Inbox",
        assignee: "owner",
        container: true,
      },
      { type: "work.created", id: LATE, at: "2026-02-01 10:01", kind: "task", domain: "wolfpack", title: "Late", assignee: "owner", partOf: LEDGER_INBOX },
    );
    const list = listWorkItems(roots, "wolfpack", false).items as { id: string; title: string; partOf: string | null }[];
    expect(list.map((i) => i.title).sort()).toEqual(["Feat", "Late", "One", "Stray", "Two"]);
    expect(list.filter((i) => ["Stray", "Late"].includes(i.title)).map((i) => i.partOf ?? null)).toEqual([null, null]);
  });

  it("a ledger event overrides the KB stage; other items keep the file's", () => {
    const roots = rig();
    ledger(roots, { type: "work.staged", id: T1, at: "2026-02-01 10:00", to: "shipped" });
    const rec = readWorkRecordFor(roots, T1)!;
    expect(rec.stage).toBe("shipped");
    expect(readWorkRecordFor(roots, T2)!.stage).toBe("plan");
  });

  it("a ledger deletion hides a KB item; a ledger-only item is added", () => {
    const roots = rig();
    ledger(
      roots,
      { type: "work.deleted", id: T2, at: "2026-02-01 10:00" },
      { type: "work.created", id: "work-wolfpack-EEEEEEE", at: "2026-02-01 10:00", kind: "task", domain: "wolfpack", title: "Ledger only", assignee: "owner" },
    );
    const got = ids(listWorkItems(roots, "wolfpack", false));
    expect(got).not.toContain(T2);
    expect(got).toContain("work-wolfpack-EEEEEEE");
    expect(readWorkRecordFor(roots, T2)).toBeUndefined();
  });

  it("the record carries the KB body and the feature's children", () => {
    const roots = rig();
    expect(readWorkRecordFor(roots, T1)!.plan).toContain("Hello from the KB");
    const feat = readWorkRecordFor(roots, F)!;
    expect(JSON.stringify(feat)).toContain(T1);
    expect(readWorkRecordFor(roots, "work-wolfpack-ZZZZZZZ")).toBeUndefined();
  });

  it("picks up a changed file (cache invalidates)", () => {
    const roots = rig();
    expect(readWorkRecordFor(roots, T1)!.title).toBe("One");
    put(roots, "wolfpack", T1, md(T1, "wolfpack", { partOf: F, title: "One renamed with longer text" }));
    expect(readWorkRecordFor(roots, T1)!.title).toBe("One renamed with longer text");
  });

  it("GET /v1/work and /v1/work/:id/record serve KB items over HTTP (domain-filtered)", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-wreads-http-"));
    tmp.push(dataDir);
    seedTokens(dataDir, []);
    const roots = hubRoots(dataDir);
    put(roots, "wolfpack", T1, md(T1, "wolfpack", { body: "Hello from the KB" }));
    put(roots, "personal", P, md(P, "personal"));
    const hub = await createHubServer({ dataDir });
    servers.push(hub);
    const list = (d: string) => fetch(`${hub.url}/v1/work?domain=${d}`, { headers: OP }).then((r) => r.json() as Promise<{ items: { id: string }[] }>);
    expect(ids(await list("wolfpack"))).toEqual([T1]);
    expect(ids(await list("personal"))).toEqual([P]);
    const rec = await fetch(`${hub.url}/v1/work/${T1}/record`, { headers: OP });
    expect(rec.status).toBe(200);
    expect(((await rec.json()) as { plan: string }).plan).toContain("Hello from the KB");
  });
});

describe("GET /v1/work narrows by ids, partOf and stage without a domain (F7-11)", () => {
  it("answers ids in request order across domains, children of a feature, and a stage filter", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-wlist-"));
    tmp.push(dataDir);
    seedTokens(dataDir, []);
    const roots = hubRoots(dataDir);
    put(roots, "wolfpack", F, md(F, "wolfpack", { kind: "feature" }));
    put(roots, "wolfpack", T1, md(T1, "wolfpack", { partOf: F, extra: ["area: infra"] }));
    put(roots, "wolfpack", T2, md(T2, "wolfpack", { partOf: F, stage: "shipped" }));
    put(roots, "personal", P, md(P, "personal"));
    const hub = await createHubServer({ dataDir });
    servers.push(hub);
    const list = (qs: string) =>
      fetch(`${hub.url}/v1/work?${qs}`, { headers: OP }).then(async (r) => ({
        status: r.status,
        body: (await r.json()) as { items: { id: string; updated?: string }[] },
      }));
    expect((await list(`ids=${P},${T1},work-wolfpack-ZZZZZZZ&fields=summary`)).body.items.map((i) => i.id)).toEqual([P, T1]);
    expect(ids((await list(`partOf=${F}`)).body)).toEqual([T1, T2]);
    expect(ids((await list(`domain=wolfpack&stage=shipped`)).body)).toEqual([T2]);
    expect((await list("stage=shipped")).status).toBe(400);
    expect(ids((await list(`domain=wolfpack&kind=feature`)).body)).toEqual([F]);
    expect(ids((await list(`domain=wolfpack&area=infra`)).body)).toEqual([T1]);
    expect((await list(`domain=wolfpack&colour=red`)).status).toBe(400); // an unknown filter is refused, never silently ignored
    expect((await list(`ids=${T1}`)).body.items[0]!.updated).toBe("2026-01-03");
  });
});

describe("GET /v1/work/:id carries the working document (F7-11)", () => {
  it("answers the item, its etag and the plan body the memory readers need", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-wbody-"));
    tmp.push(dataDir);
    seedTokens(dataDir, []);
    const roots = hubRoots(dataDir);
    const made = createWork(roots, { kind: "task", domain: "wolfpack", title: "Doc task", assignee: "ranger", successCriteria: "ok" } as never);
    const hub = await createHubServer({ dataDir });
    servers.push(hub);
    const res = await fetch(`${hub.url}/v1/work/${made.id}`, { headers: OP });
    const out = (await res.json()) as { item: { id: string; assignee: string }; etag: string; body: string | null };
    expect(res.status).toBe(200);
    expect(out.item).toMatchObject({ id: made.id, assignee: "ranger" });
    expect(out.body).toContain("Doc task");
    expect(out.etag).toMatch(/^[0-9a-f]{8}\.\d+$/);
  });
});

const at = "2026-03-01 10:00";
const T3 = "work-wolfpack-FFFFFFF";

describe("hub work reads: precedence, caching, errors", () => {
  it("a deleted file disappears and a new file appears", () => {
    const roots = rig();
    expect(ids(listWorkItems(roots, "wolfpack", false))).toContain(T2);
    unlinkSync(join(workDir(roots, "wolfpack"), `${T2}.md`));
    put(roots, "wolfpack", T3, md(T3, "wolfpack"));
    const got = ids(listWorkItems(roots, "wolfpack", false));
    expect(got).not.toContain(T2);
    expect(got).toContain(T3);
  });

  it("a same-size edit with a new mtime is picked up", () => {
    const roots = rig();
    expect(readWorkRecordFor(roots, T1)!.title).toBe("One");
    const path = join(workDir(roots, "wolfpack"), `${T1}.md`);
    writeFileSync(path, md(T1, "wolfpack", { partOf: F, title: "Uno", body: "Hello from the KB" }));
    const t = new Date(Date.now() + 5000);
    utimesSync(path, t, t);
    expect(readWorkRecordFor(roots, T1)!.title).toBe("Uno");
  });

  it("two ledger appends close together are both seen", () => {
    const roots = rig();
    ledger(roots, { type: "work.staged", id: T1, at, to: "approved" });
    expect(readWorkRecordFor(roots, T1)!.stage).toBe("approved");
    ledger(roots, { type: "work.staged", id: T1, at, to: "in_build" });
    expect(readWorkRecordFor(roots, T1)!.stage).toBe("in_build");
  });

  it("a malformed file is skipped and the list still returns", () => {
    const roots = rig();
    put(roots, "wolfpack", "work-wolfpack-GGGGGGG", "no frontmatter at all");
    put(roots, "wolfpack", "work-wolfpack-HHHHHHH", md("work-wolfpack-HHHHHHH", "wolfpack", { kind: "bogus" }));
    expect(ids(listWorkItems(roots, "wolfpack", false))).toEqual([F, T1, T2].sort());
  });

  it("rejects a hostile domain with 400 and an unknown domain lists empty", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-wreads-dom-"));
    tmp.push(dataDir);
    seedTokens(dataDir, []);
    const hub = await createHubServer({ dataDir });
    servers.push(hub);
    for (const d of ["../..", "a/b", "Wolfpack", "-x", "a..b"])
      expect((await fetch(`${hub.url}/v1/work?domain=${encodeURIComponent(d)}`, { headers: OP })).status).toBe(400);
    expect(() => listWorkItems(hubRoots(dataDir), "../..", false)).toThrow();
    const none = await fetch(`${hub.url}/v1/work?domain=nothing`, { headers: OP });
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ items: [], next: null });
  });

  it("a retired wolf's domain is not readable by its host's worker token on GET /v1/work", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-wreads-ret-"));
    tmp.push(dataDir);
    const roots = hubRoots(dataDir);
    put(roots, "wolfpack", T1, md(T1, "wolfpack"));
    const hub = await createHubServer({ dataDir });
    servers.push(hub);
    const cast = await wolfCast(hub, ["alpha"], "wolfpack");
    const read = () => fetch(`${hub.url}/v1/work?domain=wolfpack`, { headers: cast.wolves.alpha! });
    expect((await read()).status).toBe(200);
    expect((await packSeeder(hub.url, cast.operator).retire("alpha")).status).toBe(200);
    expect((await read()).status).toBe(403);
    const noDomain = await fetch(`${hub.url}/v1/work?ids=${T1}`, { headers: cast.wolves.alpha! });
    expect(await noDomain.json()).toEqual({ items: [], next: null });
  });

  it("pages with limit and cursor in id order and ends with next null", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-wreads-page-"));
    tmp.push(dataDir);
    seedTokens(dataDir, []);
    const roots = hubRoots(dataDir);
    for (const id of [T2, T1, F]) put(roots, "wolfpack", id, md(id, "wolfpack"));
    const hub = await createHubServer({ dataDir });
    servers.push(hub);
    const page = async (qs: string) =>
      (await (await fetch(`${hub.url}/v1/work?domain=wolfpack${qs}`, { headers: OP })).json()) as { items: { id: string }[]; next: string | null };
    const first = await page("&limit=2");
    expect(first).toMatchObject({ next: T1 });
    expect(ids(first)).toEqual([F, T1]);
    const second = await page(`&limit=2&cursor=${T1}`);
    expect(ids(second)).toEqual([T2]);
    expect(second.next).toBeNull();
    expect((await fetch(`${hub.url}/v1/work?domain=wolfpack&limit=0`, { headers: OP })).status).toBe(400);
  });

  it("graduated filtering holds for a file-graduated and a ledger-graduated item", () => {
    const roots = rig();
    put(roots, "wolfpack", T3, md(T3, "wolfpack", { stage: "archived", extra: ["graduated: 2026-02-02"] }));
    ledger(roots, { type: "work.graduated", id: T2, at });
    const shown = ids(listWorkItems(roots, "wolfpack", false));
    expect(shown).not.toContain(T3);
    expect(shown).not.toContain(T2);
    expect(shown).toContain(T1);
    const all = ids(listWorkItems(roots, "wolfpack", true));
    expect(all).toContain(T3);
    expect(all).toContain(T2);
  });

  it("on a touched item, unlink / unschedule / standing=false win over the file", () => {
    const roots = rig();
    put(
      roots,
      "wolfpack",
      T3,
      md(T3, "wolfpack", { extra: [`dependsOn:\n  - ${T1}\n  - ${T2}`, 'scheduledFor: "2026-04-01 09:00"', "durationMinutes: 30", "standing: true"] }),
    );
    const before = readWorkRecordFor(roots, T3)!;
    expect(before.dependsOn).toEqual([T1, T2]);
    ledger(
      roots,
      { type: "work.unlinked", id: T3, at, rel: "depends_on", target: T1 },
      { type: "work.scheduled", id: T3, at, scheduledFor: null, durationMinutes: null },
      { type: "work.standing", id: T3, at, standing: false },
    );
    const st = loadMergedWorkState(roots, "wolfpack").get(T3)!;
    expect(st.dependsOn).toEqual([T2]);
    expect(st.scheduledFor).toBeNull();
    expect(st.standing).toBe(false);
  });

  it("a touched file item keeps its loop's model pick", () => {
    const roots = rig();
    const T3 = "work-wolfpack-MMMMMMM";
    const loop = { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null };
    const model = { provider: "acme", id: "small-1" };
    put(roots, "wolfpack", T3, md(T3, "wolfpack", { extra: [`loop: '${JSON.stringify(loop)}'`, `loopModel: '${JSON.stringify(model)}'`] }));
    ledger(roots, { type: "work.retitled", id: T3, at: "2026-01-04 10:00", title: "Renamed" });
    expect(loadMergedWorkState(roots, "wolfpack").get(T3)!.loop).toEqual({ ...loop, model });
  });

  it("an untouched file item keeps links, schedule and standing", () => {
    const roots = rig();
    put(roots, "wolfpack", T3, md(T3, "wolfpack", { extra: [`dependsOn:\n  - ${T1}`, 'scheduledFor: "2026-04-01 09:00"', "standing: true"] }));
    const st = loadMergedWorkState(roots, "wolfpack").get(T3)!;
    expect(st).toMatchObject({ dependsOn: [T1], scheduledFor: "2026-04-01 09:00", schedule: { at: "2026-04-01 09:00", minutes: null }, standing: true });
  });

  it("a ledger work.created for an id that also has a file replaces the file's item", () => {
    const roots = rig();
    ledger(roots, { type: "work.created", id: T1, at, kind: "task", domain: "wolfpack", title: "From ledger", assignee: "owner" });
    expect(readWorkRecordFor(roots, T1)!.title).toBe("From ledger");
    expect(ids(listWorkItems(roots, "wolfpack", false)).filter((i) => i === T1)).toHaveLength(1);
  });

  it("the record's log tail comes from the file's ## Log section", () => {
    const roots = rig();
    put(roots, "wolfpack", T3, md(T3, "wolfpack", { log: ["- **2026-01-05 10:00** — Built it", "- **2026-01-06 11:00** — Shipped it"] }));
    const rec = readWorkRecordFor(roots, T3)!;
    expect(rec.log).toEqual(["**2026-01-05 10:00** — Built it", "**2026-01-06 11:00** — Shipped it"]);
    expect(rec.plan).not.toContain("Built it");
  });
});

describe("hub writes to an item that exists only in the KB copy", () => {
  it("gives a clear not-found error and writes nothing (writes still fold the hub ledger only)", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-wreads-w-"));
    tmp.push(dataDir);
    seedTokens(dataDir, []);
    put(hubRoots(dataDir), "wolfpack", T1, md(T1, "wolfpack"));
    const hub = await createHubServer({ dataDir });
    servers.push(hub);
    const r = await fetch(`${hub.url}/v1/work/${T1}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...OP },
      body: JSON.stringify({ stage: "shipped" }),
    });
    expect(r.status).toBe(404);
    expect(JSON.stringify(await r.json())).toContain(T1);
  });
});
