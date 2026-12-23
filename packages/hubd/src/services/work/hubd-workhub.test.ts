/** F7-2: the /v1/work group's revision, atomic batch, Record route and Idempotency-Key, over HTTP. */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer as createRawHubServer, type HubServer } from "../../server.js";
import { OP, registerWolfOnHost, seedTokens } from "../../testing/tokens.js";
import { FIXTURE_DOMAIN, seedFixture } from "../../testing/fixture.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

interface Rig {
  hub: HubServer;
  dir: string;
  t1: string;
  t2: string;
  feature: string;
}
async function rig(): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), "hubd-workhub-"));
  tmp.push(dir);
  const seeded = seedFixture(dir);
  seedTokens(dir, ["h1"]);
  const hub = await createRawHubServer({ dataDir: dir });
  servers.push(hub);
  return { hub, dir, t1: seeded.tasks[0]!, t2: seeded.tasks[1]!, feature: seeded.feature.id };
}
const call = (r: Rig, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(r.hub.url + path, {
    method,
    headers: { "Content-Type": "application/json", ...OP, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ledgerPath = (r: Rig) => join(r.dir, "ledger", "work-events.jsonl");
const ledgerHash = (r: Rig) =>
  createHash("sha256")
    .update(readFileSync(ledgerPath(r)))
    .digest("hex");
const ledgerLines = (r: Rig) => readFileSync(ledgerPath(r), "utf8").split("\n").filter(Boolean).length;
const etagOf = async (r: Rig, id: string) => ((await (await call(r, "GET", `/v1/work/${id}/record`)).json()) as { etag: string }).etag;
const revOf = (etag: string) => Number(etag.split(".")[1]);
const mdDir = (r: Rig) => join(r.dir, "kb", "base", "domains", FIXTURE_DOMAIN, "work");
const mdSnapshot = (r: Rig) => Object.fromEntries(readdirSync(mdDir(r)).map((f) => [f, readFileSync(join(mdDir(r), f), "utf8")]));

describe("PATCH /v1/work (batch)", () => {
  it("commits mixed ops on several items together, appends only their events, and answers each item's new etag", async () => {
    const r = await rig();
    const [e1, e2] = [await etagOf(r, r.t1), await etagOf(r, r.t2)];
    const before = ledgerLines(r);
    const res = await call(r, "PATCH", "/v1/work", {
      ops: [
        { id: r.t1, if_match: e1, title: "Renamed first" },
        { id: r.t2, if_match: e2, title: "Renamed second" },
      ],
    });
    expect(res.status).toBe(200);
    expect(ledgerLines(r)).toBe(before + 2);
    const body = (await res.json()) as { results: { id: string; etag: string }[] };
    expect(body.results.map((x) => x.id)).toEqual([r.t1, r.t2]);
    expect(body.results[0]!.etag).toBe(await etagOf(r, r.t1));
    expect(revOf(body.results[0]!.etag)).toBe(revOf(e1) + 1);
    expect(revOf(body.results[1]!.etag)).toBe(revOf(e2) + 1);
    expect(existsSync(join(r.dir, "tmp"))).toBe(false); // no scratch directory
  });

  it("a failing op leaves the ledger and every .md byte-identical", async () => {
    const r = await rig();
    const [e1, e2] = [await etagOf(r, r.t1), await etagOf(r, r.t2)];
    const hash = ledgerHash(r);
    const md = mdSnapshot(r);
    const res = await call(r, "PATCH", "/v1/work", {
      ops: [
        { id: r.t1, if_match: e1, title: "Fine" },
        { id: r.t2, if_match: e2, stage: "nonsense" },
      ],
    });
    expect(res.status).toBe(400);
    expect(ledgerHash(r)).toBe(hash);
    expect(mdSnapshot(r)).toEqual(md);
    // control: the same batch without the failing op applies
    expect((await call(r, "PATCH", "/v1/work", { ops: [{ id: r.t1, if_match: e1, title: "Fine" }] })).status).toBe(200);
    expect(ledgerHash(r)).not.toBe(hash);
  });

  it("a stale if_match is 412 precondition_failed naming the first failing op and its current etag, and applies nothing", async () => {
    const r = await rig();
    const e1 = await etagOf(r, r.t1);
    const e2 = await etagOf(r, r.t2);
    expect((await call(r, "PATCH", `/v1/work/${r.t2}`, { note: "moves the revision" })).status).toBe(200);
    const hash = ledgerHash(r);
    const res = await call(r, "PATCH", "/v1/work", {
      ops: [
        { id: r.t1, if_match: e1, note: "x" },
        { id: r.t2, if_match: e2, note: "y" },
      ],
    });
    expect(res.status).toBe(412);
    expect(await res.json()).toMatchObject({ error: { code: "precondition_failed", details: { index: "1", id: r.t2, etag: await etagOf(r, r.t2) } } });
    expect(ledgerHash(r)).toBe(hash);
  });

  it("refuses a batch that mixes body or Record content ops with ledger ops, applying nothing", async () => {
    const r = await rig();
    const [e1, e2] = [await etagOf(r, r.t1), await etagOf(r, r.t2)];
    const hash = ledgerHash(r);
    const res = await call(r, "PATCH", "/v1/work", {
      ops: [
        { id: r.t1, if_match: e1, note: "x" },
        { id: r.t2, if_match: e2, section: { name: "plan", text: "P" } },
      ],
    });
    expect(res.status).toBe(400);
    expect(ledgerHash(r)).toBe(hash);
    // control: the content ops alone are one batch that applies
    expect((await call(r, "PATCH", "/v1/work", { ops: [{ id: r.t2, if_match: e2, section: { name: "plan", text: "P" } }] })).status).toBe(200);
  });
});

describe("POST /v1/work with an array", () => {
  it("creates every item in order and answers {items}; GET /v1/work pages by limit and cursor", async () => {
    const r = await rig();
    const mk = (title: string) => ({ kind: "task", domain: FIXTURE_DOMAIN, title, assignee: "h1" });
    const res = await call(r, "POST", "/v1/work", [mk("First"), mk("Second")], { "Idempotency-Key": "arr-1" });
    expect(res.status).toBe(201);
    const made = ((await res.json()) as { items: { item: { id: string; title: string } }[] }).items;
    expect(made.map((m) => m.item.title)).toEqual(["First", "Second"]);
    const first = (await (await call(r, "GET", `/v1/work?workspace=${FIXTURE_DOMAIN}&limit=1`)).json()) as { items: { id: string }[]; next: string | null };
    expect(first.items).toHaveLength(1);
    expect(first.next).not.toBeNull();
    const second = (await (await call(r, "GET", `/v1/work?workspace=${FIXTURE_DOMAIN}&limit=500&cursor=${first.next}`)).json()) as {
      items: { id: string }[];
      next: string | null;
    };
    expect(second.items.map((i) => i.id)).not.toContain(first.items[0]!.id);
    expect(second.next).toBeNull();
  });
});

describe("POST /v1/work array limits and the workspace filter alias", () => {
  const mk = (title: string, extra: Record<string, unknown> = {}) => ({ kind: "task", domain: FIXTURE_DOMAIN, title, assignee: "h1", ...extra });
  const count = async (r: Rig) =>
    ((await (await call(r, "GET", `/v1/work?workspace=${FIXTURE_DOMAIN}&limit=500`)).json()) as { items: unknown[] }).items.length;

  it("refuses more than 50 items, and a batch with one bad item creates none of them", async () => {
    const r = await rig();
    const before = await count(r);
    expect(
      (
        await call(
          r,
          "POST",
          "/v1/work",
          Array.from({ length: 51 }, (_, i) => mk(`T${i}`)),
        )
      ).status,
    ).toBe(400);
    expect((await call(r, "POST", "/v1/work", [mk("Good"), mk("Bad", { bogusField: 1 })])).status).toBe(400); // schema failure
    expect((await call(r, "POST", "/v1/work", [mk("Good"), mk("Orphan", { partOf: "work-nowhere-0000000" })])).status).toBeGreaterThanOrEqual(400); // a failure while creating
    expect(await count(r)).toBe(before);
  });

  it("GET /v1/work takes `workspace` as `domain`, and refuses both when they differ", async () => {
    const r = await rig();
    const a = (await (await call(r, "GET", `/v1/work?workspace=${FIXTURE_DOMAIN}`)).json()) as { items: unknown[] };
    const b = (await (await call(r, "GET", `/v1/work?domain=${FIXTURE_DOMAIN}`)).json()) as { items: unknown[] };
    expect(a.items.length).toBeGreaterThan(0);
    expect(a.items).toEqual(b.items);
    expect((await call(r, "GET", `/v1/work?domain=${FIXTURE_DOMAIN}&workspace=other`)).status).toBe(400);
    expect((await call(r, "GET", `/v1/work?domain=${FIXTURE_DOMAIN}&workspace=${FIXTURE_DOMAIN}`)).status).toBe(200);
  });
});

describe("revision and ETag", () => {
  it("GET and PATCH carry the ETag header; If-None-Match on the current etag is 304", async () => {
    const r = await rig();
    const got = await call(r, "GET", `/v1/work/${r.t1}`);
    expect(got.status).toBe(200);
    const tag = got.headers.get("etag")!;
    expect(tag).toMatch(/^"[0-9a-f]{8}\.\d+"$/);
    expect(((await got.json()) as { item: { id: string } }).item.id).toBe(r.t1);
    expect((await call(r, "GET", `/v1/work/${r.t1}`, undefined, { "If-None-Match": tag })).status).toBe(304);
    const patched = await call(r, "PATCH", `/v1/work/${r.t1}`, { note: "n" }, { "If-Match": tag });
    expect(patched.status).toBe(200);
    expect(patched.headers.get("etag")).toBe(`"${await etagOf(r, r.t1)}"`);
    expect(patched.headers.get("etag")).not.toBe(tag);
  });
});

describe("POST /v1/work/:id/record", () => {
  it("appends Record lines and bumps the revision; a line whose ids are already there adds nothing and does not bump", async () => {
    const r = await rig();
    const before = await etagOf(r, r.t1);
    const line = { at: "2026-12-01T09:30:00.000Z", src: "ranger", kind: "decision", text: "Use the hub ledger", ids: ["obs-1"] };
    const first = await call(r, "POST", `/v1/work/${r.t1}/record`, { lines: [line] });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, added: 1, etag: `${before.split(".")[0]}.${revOf(before) + 1}` });
    const record = (await (await call(r, "GET", `/v1/work/${r.t1}/record`)).json()) as { etag: string };
    expect(record.etag).toBe(`${before.split(".")[0]}.${revOf(before) + 1}`);
    const again = await call(r, "POST", `/v1/work/${r.t1}/record`, { lines: [line] });
    expect(await again.json()).toMatchObject({ added: 0, etag: record.etag });
  });
});

describe("Idempotency-Key on /v1/work writes", () => {
  it("replays the first answer for create, single PATCH, batch and Record, and applies nothing twice", async () => {
    const r = await rig();
    // create
    const make = { kind: "task", domain: FIXTURE_DOMAIN, title: "Keyed task", assignee: "howler", partOf: r.feature, successCriteria: "ok" };
    const c1 = await call(r, "POST", "/v1/work", make, { "Idempotency-Key": "k-create" });
    const c2 = await call(r, "POST", "/v1/work", make, { "Idempotency-Key": "k-create" });
    expect(c1.status).toBe(201);
    expect(await c2.json()).toEqual(await c1.json());
    const created = ledgerHash(r);
    // single PATCH: the replay still carries the OLD If-Match (a lost ack) and must not be a false 409
    const tag = await etagOf(r, r.t1);
    const p1 = await call(r, "PATCH", `/v1/work/${r.t1}`, { title: "once" }, { "Idempotency-Key": "k-patch", "If-Match": tag });
    const afterPatch = ledgerHash(r);
    const p2 = await call(r, "PATCH", `/v1/work/${r.t1}`, { title: "once" }, { "Idempotency-Key": "k-patch", "If-Match": tag });
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(await p2.json()).toEqual(await p1.json());
    expect(ledgerHash(r)).toBe(afterPatch);
    expect(afterPatch).not.toBe(created);
    // batch
    const body = { ops: [{ id: r.t2, if_match: await etagOf(r, r.t2), title: "batched" }] };
    const b1 = await call(r, "PATCH", "/v1/work", body, { "Idempotency-Key": "k-batch" });
    const afterBatch = ledgerHash(r);
    const b2 = await call(r, "PATCH", "/v1/work", body, { "Idempotency-Key": "k-batch" });
    expect(b1.status).toBe(200);
    expect(await b2.json()).toEqual(await b1.json());
    expect(ledgerHash(r)).toBe(afterBatch);
    // Record
    const rec = { lines: [{ at: "2026-12-01T09:30:00.000Z", src: "ranger", kind: "change", text: "Moved it", ids: ["obs-9"] }] };
    const r1 = await call(r, "POST", `/v1/work/${r.t2}/record`, rec, { "Idempotency-Key": "k-record" });
    const r2 = await call(r, "POST", `/v1/work/${r.t2}/record`, rec, { "Idempotency-Key": "k-record" });
    const recBody = (await r1.json()) as { added: number };
    expect(await r2.json()).toEqual(recBody);
    expect(recBody.added).toBe(1);
    // the same key with another body is a 422
    const bad = await call(r, "PATCH", `/v1/work/${r.t1}`, { title: "different" }, { "Idempotency-Key": "k-patch" });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as any).error).toMatchObject({ code: "idempotency_mismatch", message: "this Idempotency-Key was used for a different request" });
  });
});

describe("PATCH /v1/work/:id assignee rules", () => {
  it("a move under a feature held by another wolf hands the task to that wolf, and an unknown assignee is a 400", async () => {
    const r = await rig();
    await registerWolfOnHost(r.hub, OP, "ranger", "h1");
    await registerWolfOnHost(r.hub, OP, "howler", "h1");
    const other = (await (
      await call(r, "POST", "/v1/work", { kind: "feature", domain: FIXTURE_DOMAIN, title: "Ranger's feature", assignee: "ranger", body: "x" })
    ).json()) as { item: { id: string } };
    const moved = await call(r, "PATCH", `/v1/work/${r.t1}`, { moveTo: other.item.id });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({ item: { partOf: other.item.id, assignee: "ranger" }, reassigned: [{ id: r.t1, from: "howler", to: "ranger" }] });
    const bad = await call(r, "PATCH", `/v1/work/${r.t2}`, { assignee: "nobody" });
    expect(bad.status).toBe(400);
  });
});

describe("GET /v1/work reads and the ETag across writes and a restart", () => {
  it("ids= answers in request order without repeats and refuses more than 200", async () => {
    const r = await rig();
    const res = await call(r, "GET", `/v1/work?ids=${r.t2},${r.t1},${r.t2}&fields=summary`);
    expect(((await res.json()) as { items: { id: string; successCriteria?: unknown }[] }).items.map((i) => i.id)).toEqual([r.t2, r.t1]);
    const many = Array.from({ length: 201 }, (_, i) => `work-wolfpack-${String(i).padStart(7, "A")}`).join(",");
    expect((await call(r, "GET", `/v1/work?ids=${many}`)).status).toBe(400);
  });

  it("the list is the summary shape: no success criteria, and archived items stay out unless archived=1", async () => {
    const r = await rig();
    const first = (await (await call(r, "GET", `/v1/work?domain=${FIXTURE_DOMAIN}&fields=summary`)).json()) as { items: Record<string, unknown>[] };
    expect(first.items.length).toBeGreaterThan(0);
    expect(first.items.every((i) => !("successCriteria" in i))).toBe(true);
    expect((await call(r, "PATCH", `/v1/work/${r.t2}`, { stage: "archived" })).status).toBe(200);
    const ids = async (q: string) =>
      ((await (await call(r, "GET", `/v1/work?domain=${FIXTURE_DOMAIN}${q}`)).json()) as { items: { id: string }[] }).items.map((i) => i.id);
    expect(await ids("&archived=0")).not.toContain(r.t2);
    expect(await ids("&archived=1")).toContain(r.t2);
  });

  it("each kind of write moves the etag by one, and the etag and an Idempotency-Key survive a hub restart", async () => {
    const r = await rig();
    let tag = await etagOf(r, r.t1);
    const bump = async (label: string, res: Response) => {
      expect(res.status, label).toBeLessThan(300);
      const next = await etagOf(r, r.t1);
      expect(revOf(next), label).toBe(revOf(tag) + 1);
      tag = next;
    };
    await bump("field", await call(r, "PATCH", `/v1/work/${r.t1}`, { title: "Renamed" }));
    await bump("note", await call(r, "PATCH", `/v1/work/${r.t1}`, { note: "hello" }));
    await bump(
      "record",
      await call(r, "POST", `/v1/work/${r.t1}/record`, { lines: [{ at: "2026-12-01T10:00:00Z", src: "howler", kind: "change", text: "x", ids: ["n1"] }] }),
    );
    const keyed = await call(r, "PATCH", `/v1/work/${r.t1}`, { title: "Keyed" }, { "Idempotency-Key": "k-restart" });
    const keyedBody = await keyed.text();
    tag = await etagOf(r, r.t1);
    await r.hub.close();
    servers.pop();
    const hub2 = await createRawHubServer({ dataDir: r.dir });
    servers.push(hub2);
    const r2 = { ...r, hub: hub2 };
    expect(await etagOf(r2, r.t1)).toBe(tag);
    const again = await call(r2, "PATCH", `/v1/work/${r.t1}`, { title: "Keyed" }, { "Idempotency-Key": "k-restart" });
    expect(await again.text()).toBe(keyedBody); // replayed from the stored answer, not applied twice
    expect(await etagOf(r2, r.t1)).toBe(tag);
    const other = await call(r2, "PATCH", `/v1/work/${r.t2}`, { title: "Keyed" }, { "Idempotency-Key": "k-restart" });
    expect(other.status).toBe(422); // the same key on another path
  });

  it("a note on an archived item is 409 with the typed record_closed code, not the generic one", async () => {
    const r = await rig();
    expect((await call(r, "PATCH", `/v1/work/${r.t2}`, { stage: "archived" })).status).toBe(200);
    const res = await call(r, "PATCH", `/v1/work/${r.t2}`, { note: "late" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "conflict", details: { code: "record_closed" } } });
  });

  it("creating or moving under an archived feature is 409 parent_closed", async () => {
    const r = await rig();
    const feat = (await (
      await call(r, "POST", "/v1/work", { kind: "feature", domain: FIXTURE_DOMAIN, title: "Closed one", assignee: "howler", body: "x" })
    ).json()) as { item: { id: string } };
    expect((await call(r, "PATCH", `/v1/work/${feat.item.id}`, { stage: "archived" })).status).toBe(200);
    const create = await call(r, "POST", "/v1/work", {
      kind: "task",
      domain: FIXTURE_DOMAIN,
      title: "Late",
      assignee: "howler",
      partOf: feat.item.id,
      successCriteria: "ok",
    });
    expect(create.status).toBe(409);
    expect(await create.json()).toMatchObject({ error: { details: { code: "parent_closed" } } });
    const move = await call(r, "PATCH", `/v1/work/${r.t1}`, { moveTo: feat.item.id });
    expect(move.status).toBe(409);
  });
});
