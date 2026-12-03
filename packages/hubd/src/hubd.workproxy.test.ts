/** The hub-proxied Work API (work-proxy.ts): shapes of the agent's /work routes, whitelist, and worker-token scoping. */
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { workLedgerFile } from "@wolfpack/kb/shared";
import { createHubServer as createRaw, type HubServer } from "./server.js";
import { hubRoots } from "./layout.js";
import { applyOps } from "./work-writes.js";
import { createHash } from "node:crypto";
import { tokensFile } from "./layout.js";
import { etagOfBody } from "./work-reads.js";
import { exportHub, importHub } from "./export.js";
import { OP, OP_TOKEN, seedTokens, workerTokenFor } from "./testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

async function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-wproxy-"));
  tmp.push(dataDir);
  seedTokens(dataDir, ["hA", "hB"]);
  const hub = await createRaw({ dataDir });
  servers.push(hub);
  const reg = (p: string, b: unknown, m = "POST") => fetch(hub.url + p, { method: m, headers: { "Content-Type": "application/json", ...OP }, body: JSON.stringify(b) });
  for (const d of ["personal", "other"]) await reg("/v1/registry/domains", { name: d });
  for (const h of ["hA", "hB"]) await reg("/v1/registry/hosts", { name: h });
  await reg("/v1/registry/wolves", { name: "wa", host: "hA", domains: ["personal"] });
  await reg("/v1/registry/wolves", { name: "wb", host: "hB", domains: ["other"] });
  // the proxy speaks X-API-Key (what the Work clients send); a bearer is accepted too
  const call = (key: string, method: string, path: string, body?: unknown, wolf?: string) =>
    fetch(`${hub.url}/v1/workapi/work${path}`, { method, headers: { "X-API-Key": key, ...(wolf ? { "X-Wolf": wolf } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const A = workerTokenFor("hA");
  const B = workerTokenFor("hB");
  return { hub, call, A, B, reg, dataDir };
}
const feature = { kind: "feature", domain: "personal", title: "Proxy me", assignee: "wa", body: "x" };

describe("hub work proxy", () => {
  it("the allow-list is the wolf's pack roles: a PATCH /v1/pack changes it at once, without a restart", async () => {
    const { call, hub, A, reg } = await rig();
    const own = (await (await call(A, "POST", "", { ...feature, title: "mine" })).json()) as { id: string };
    const foreign = await reg("/v1/work", { ...feature, domain: "other", title: "theirs", assignee: "wb" });
    const foreignId = ((await foreign.json()) as { id?: string }).id;
    const got = await fetch(hub.url + "/v1/pack", { headers: OP });
    const patch = await fetch(hub.url + "/v1/pack", { method: "PATCH", headers: { "Content-Type": "application/json", "If-Match": got.headers.get("etag")!, ...OP }, body: JSON.stringify({ patch: { wolves: { wa: { roles: { personal: null, other: "reader" } } } } }) });
    expect(patch.status).toBe(200);
    expect(((await (await call(A, "GET", "")).json()) as { items: { title: string }[] }).items.map((i) => i.title)).toEqual(["theirs"]);
    expect((await call(A, "GET", `/${own.id}`)).status).toBe(404);
    expect((await call(A, "POST", "", { ...feature, title: "x" })).status).toBe(403);
    expect(foreignId).toBeDefined();
    expect((await call(A, "GET", `/${foreignId}`)).status).toBe(200);
  });

  it("rejects a missing/invalid key (401) and accepts the worker token as X-API-Key", async () => {
    const { call, hub, A } = await rig();
    expect((await fetch(`${hub.url}/v1/workapi/work`)).status).toBe(401);
    expect((await call("nope", "GET", "")).status).toBe(401);
    const r = await call(A, "GET", "?domain=personal");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ items: [] });
    // the key is NOT accepted on any other prefix
    expect((await fetch(`${hub.url}/v1/work?domain=personal`, { headers: { "X-API-Key": A } })).status).toBe(401);
  });

  it("GET /work?ids= returns only the named items: deduped, unknown skipped, empty = absent, over 200 = 400", async () => {
    const { call, A } = await rig();
    const mk = async (title: string) => ((await (await call(A, "POST", "", { ...feature, title })).json()) as { id: string }).id;
    const [a, b, c] = [await mk("a"), await mk("b"), await mk("c")];
    const ids = async (q: string) => ((await (await call(A, "GET", q)).json()) as { items: { id: string }[] }).items.map((i) => i.id).sort();
    expect(await ids(`?domain=personal&ids=${a},${b},${a},work-personal-Zzzzzzz`)).toEqual([a, b].sort());
    expect(await ids(`?domain=other&ids=${a}`)).toEqual([]); // the other filters still apply
    expect(await ids("?domain=personal&ids=")).toEqual([a, b, c].sort()); // empty ids= is as if absent
    const many = Array.from({ length: 201 }, (_, i) => `work-personal-X${String(i).padStart(6, "0")}`).join(",");
    const r = await call(A, "GET", `?ids=${many}`);
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: expect.stringContaining("200") });
  });

  it("GET /work?fields=summary drops successCriteria, archived=0 drops archived items, no params is unchanged", async () => {
    const { call, A } = await rig();
    const mk = async (title: string) => ((await (await call(A, "POST", "", { ...feature, title, successCriteria: "done when x" })).json()) as { id: string }).id;
    const [live, old] = [await mk("live"), await mk("old")];
    await call(A, "PATCH", `/${live}`, { note: "hello" });
    await call(OP_TOKEN, "PATCH", `/${old}`, { stage: "archived" });
    type Row = Record<string, unknown> & { id: string };
    const list = async (q: string) => ((await (await call(A, "GET", `?domain=personal${q}`)).json()) as { items: Row[] }).items;
    const full = await list("");
    expect(full.map((i) => i.id).sort()).toEqual([live, old].sort());
    const fl = full.find((i) => i.id === live)!;
    expect(fl.successCriteria).toBe("done when x");
    const slim = await list("&fields=summary");
    expect(slim.map((i) => i.id).sort()).toEqual([live, old].sort());
    const sl = slim.find((i) => i.id === live)!;
    expect("successCriteria" in sl).toBe(false);
    const { successCriteria: _s, ...rest } = fl;
    expect(sl).toEqual(rest);
    expect((await list("&archived=0")).map((i) => i.id)).toEqual([live]);
    expect((await list("&archived=0&fields=summary"))[0]).toEqual(rest);
  });

  it("create / get / patch / graduate keep the agent shapes for the wolf's own host", async () => {
    const { call, A } = await rig();
    const c = await call(A, "POST", "", feature);
    expect(c.status).toBe(201);
    const { id, item } = (await c.json()) as { id: string; item: { assignee: string } };
    expect(id).toMatch(/^work-personal-/);
    expect(item.assignee).toBe("wa");
    const g = await call(A, "GET", `/${id}`);
    expect(g.status).toBe(200);
    expect(await g.json()).toMatchObject({ item: { id }, body: expect.anything() });
    const t = await call(A, "POST", "", { kind: "task", domain: "personal", title: "T", assignee: "wa", partOf: id, successCriteria: "ok" });
    const tid = ((await t.json()) as { id: string }).id;
    expect((await call(A, "PATCH", `/${tid}`, { stage: "shipped" })).status).toBe(200);
    expect((await call(A, "PATCH", `/${id}`, { note: "hello" })).status).toBe(200);
    const list = (await (await call(A, "GET", `?partOf=${id}`)).json()) as { items: { id: string }[] };
    expect(list.items.map((i) => i.id)).toEqual([tid]);
    expect((await call(OP_TOKEN, "POST", `/${id}/graduate`)).status).toBe(200);
  });

  it("GET /work/:id carries the ship date the fold recorded, and an old note line in the ledger is ignored: it moves neither the ship date nor updated (F7-4)", async () => {
    const { call, A, hub } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    const ev = (e: object) => JSON.stringify({ id, ...e }) + "\n";
    appendFileSync(workLedgerFile(hubRoots(hub.dataDir)), ev({ type: "work.staged", at: "2026-11-18 09:00", to: "shipped" }) + ev({ type: "work.noted", at: "2026-11-21 09:00", text: "Shipped for graduation: all tasks complete." }));
    const got = (await (await call(A, "GET", `/${id}`)).json()) as { item: { shipped?: string; updated: string } };
    expect(got.item.shipped).toBe("2026-11-18");
    expect(got.item.updated).toBe("2026-11-18");
  });

  it("GET /work/:id carries an etag; PATCH with a stale If-Match is 409 conflict naming the current etag, a matching or absent one is applied", async () => {
    const { call, hub, A } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    const etag = async () => ((await (await call(A, "GET", `/${id}`)).json()) as { etag?: string }).etag;
    const patch = (body: unknown, ifMatch?: string) =>
      fetch(`${hub.url}/v1/workapi/work/${id}`, { method: "PATCH", headers: { "X-API-Key": A, "Content-Type": "application/json", ...(ifMatch ? { "If-Match": ifMatch } : {}) }, body: JSON.stringify(body) });
    const first = await etag();
    expect(typeof first).toBe("string");
    expect((await patch({ section: { name: "Record", text: "- one" } })).status).toBe(200);
    const current = await etag();
    expect(current).not.toBe(first);
    const stale = await patch({ section: { name: "Record", text: "- stale" } }, first);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "conflict", details: { etag: current } });
    expect((await patch({ section: { name: "Record", text: "- two" } }, current)).status).toBe(200);
    expect((await patch({ section: { name: "Record", text: "- any" } }, "*")).status).toBe(200); // If-Match: * matches any existing item (F1c grammar)
    expect((await patch({ section: { name: "Record", text: "- quoted" } }, `"${(await etag())!}"`)).status).toBe(200);
  });

  it("the etag is <epoch>.<revision>: +1 for every write kind (note, field, stage, section, Record append, batch), a failed write leaves it, a stale If-Match is 409 conflict, and it survives a hub restart", async () => {
    const { call, hub, A, dataDir } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    const read = async (c = call, key = A) => (await (await c(key, "GET", `/${id}`)).json()) as { etag: string; item: { id: string } };
    const first = (await read()).etag;
    const epoch = first.split(".")[0]!;
    expect(first).toBe(`${epoch}.1`); // a new item is written once, at revision 1
    const rev = async () => (await read()).etag;
    const writes: unknown[] = [
      { note: "n" },
      { title: "Renamed" },
      { stage: "approved" },
      { section: { name: "Record", text: "- one" } },
      { op: "recordAppend", lines: [{ at: "2026-11-09T14:05:00.000Z", src: "wa", kind: "decision", text: "d", ids: ["r1"] }] },
      { ops: [{ note: "a" }, { title: "Again" }] },
    ];
    let want = 1;
    for (const w of writes) {
      expect((await call(A, "PATCH", `/${id}`, w)).status).toBe(200);
      want += 1;
      expect(await rev()).toBe(`${epoch}.${want}`);
    }
    expect(want).toBe(7);
    expect((await call(A, "PATCH", `/${id}`, { stage: "not-a-stage" })).status).toBeGreaterThanOrEqual(400);
    expect(await rev()).toBe(`${epoch}.7`);
    const ifMatchPatch = (url: string, etag: string) => fetch(`${url}/v1/workapi/work/${id}`, { method: "PATCH", headers: { "X-API-Key": A, "Content-Type": "application/json", "If-Match": etag }, body: JSON.stringify({ note: "x" }) });
    const stale = await ifMatchPatch(hub.url, `${epoch}.6`);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "conflict", details: { etag: `${epoch}.7` } });
    expect((await ifMatchPatch(hub.url, `${epoch}.7`)).status).toBe(200);
    // reload: a fresh hub on the same data dir serves the same epoch and revision (8 after the write above)
    await servers.pop()!.close();
    const hub2 = await createRaw({ dataDir });
    servers.push(hub2);
    const again = (await (await fetch(`${hub2.url}/v1/workapi/work/${id}`, { headers: { "X-API-Key": A } })).json()) as { etag: string };
    expect(again.etag).toBe(`${epoch}.8`);
    // an unchanged item answers 304 to its own ETag (no body); a changed one answers 200
    const cond = (inm: string) => fetch(`${hub2.url}/v1/workapi/work/${id}`, { headers: { "X-API-Key": A, "If-None-Match": inm } });
    const hit = await cond(`"${epoch}.8"`);
    expect(hit.status).toBe(304);
    expect(await hit.text()).toBe("");
    expect((await cond(`"${epoch}.7"`)).status).toBe(200);
    // the .md revision is a rendered copy, never input (F7-4): forging or stripping it changes neither etag nor revision
    await servers.pop()!.close();
    const file = join(hubRoots(dataDir).kbBase, "domains", "personal", "work", `${id}.md`);
    writeFileSync(file, readFileSync(file, "utf-8").replace(/^revision: .*\n/m, "revision: 99\n"));
    const hub3 = await createRaw({ dataDir });
    servers.push(hub3);
    const forged = (await (await fetch(`${hub3.url}/v1/workapi/work/${id}`, { headers: { "X-API-Key": A } })).json()) as { etag: string; revision: number };
    expect(forged.etag).toBe(`${epoch}.8`);
    expect(forged.revision).toBe(8);
    writeFileSync(file, readFileSync(file, "utf-8").replace(/^revision: .*\n/m, ""));
    const stripped = (await (await fetch(`${hub3.url}/v1/workapi/work/${id}`, { headers: { "X-API-Key": A } })).json()) as { etag: string };
    expect(stripped.etag).toBe(`${epoch}.8`);
  });

  it("a write that rewrites several items bumps each: shipping the last task auto-ships its parent feature", async () => {
    const { call, A } = await rig();
    const fid = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    const tid = ((await (await call(A, "POST", "", { kind: "task", domain: "personal", title: "T", assignee: "wa", partOf: fid, successCriteria: "ok" })).json()) as { id: string }).id;
    const rev = async (i: string) => ((await (await call(A, "GET", `/${i}`)).json()) as { revision: number }).revision;
    const before = [await rev(fid), await rev(tid)];
    expect((await call(A, "PATCH", `/${tid}`, { stage: "shipped" })).status).toBe(200);
    const f = (await (await call(A, "GET", `/${fid}`)).json()) as { item: { stage: string } };
    expect(f.item.stage).toBe("shipped");
    expect([await rev(fid), await rev(tid)]).toEqual([before[0]! + 1, before[1]! + 1]);
  });

  it("If-Match still accepts a pre-upgrade body-hash etag while the body is unchanged, and an import starts a new epoch so an old etag never matches", async () => {
    const { call, hub, A, dataDir } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    const etag = ((await (await call(A, "GET", `/${id}`)).json()) as { etag: string }).etag;
    const body = ((await (await call(A, "GET", `/${id}`)).json()) as { body: string }).body;
    const hash = etagOfBody(readFileSync(join(hubRoots(dataDir).kbBase, "domains", "personal", "work", `${id}.md`), "utf-8").split(/^---\n[\s\S]*?\n---\n/)[1]!.trim());
    expect(body).toContain("x");
    const patch = (url: string, im: string) => fetch(`${url}/v1/workapi/work/${id}`, { method: "PATCH", headers: { "X-API-Key": A, "Content-Type": "application/json", "If-Match": im }, body: JSON.stringify({ note: "n" }) });
    expect((await patch(hub.url, hash)).status).toBe(200);
    // restore: export, import into a fresh dir, serve it. Same revision count, new epoch.
    await servers.pop()!.close();
    const out = join(mkdtempSync(join(tmpdir(), "hubd-wproxy-out-")), "a.tar");
    tmp.push(dirname(out));
    exportHub({ dataDir, out });
    const target = join(mkdtempSync(join(tmpdir(), "hubd-wproxy-in-")), "data");
    tmp.push(dirname(target));
    importHub({ dataDir: target, in: out });
    seedTokens(target, ["hA", "hB"]); // tokens are not part of an export
    const restored = await createRaw({ dataDir: target });
    servers.push(restored);
    const got = (await (await fetch(`${restored.url}/v1/workapi/work/${id}`, { headers: { "X-API-Key": A } })).json()) as { etag: string };
    expect(got.etag.split(".")[1]).toBe(etag.split(".")[1] && String(Number(etag.split(".")[1]) + 1));
    expect(got.etag.split(".")[0]).not.toBe(etag.split(".")[0]);
    const res = await patch(restored.url, `${etag.split(".")[0]}.${got.etag.split(".")[1]}`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "conflict", details: { etag: got.etag } });
  });

  it("answers 409 parent_closed (create and move) for a graduated parent, with the message", async () => {
    const { call, A } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    const t = await call(A, "POST", "", { kind: "task", domain: "personal", title: "T", assignee: "wa" }); // parentless: lands in the Inbox
    const tid = ((await t.json()) as { id: string }).id;
    expect((await call(OP_TOKEN, "POST", `/${id}/graduate`)).status).toBe(200);
    const c = await call(A, "POST", "", { kind: "task", domain: "personal", title: "late", assignee: "wa", partOf: id });
    expect(c.status).toBe(409);
    expect(await c.json()).toMatchObject({ code: "parent_closed", error: expect.stringContaining(`${id} "`) });
    const mv = await call(A, "PATCH", `/${tid}`, { moveTo: id });
    expect(mv.status).toBe(409);
    expect(((await mv.json()) as { error: string }).error).toContain("has graduated");
  });

  it("a worker token cannot see, change or graduate another host's work, nor create for a foreign wolf/domain", async () => {
    const { call, A, B } = await rig();
    const mine = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    // B (host hB, domain other): the item is absent for reads
    expect((await call(B, "GET", `/${mine}`)).status).toBe(404);
    expect(((await (await call(B, "GET", "")).json()) as { items: unknown[] }).items).toEqual([]);
    // writes: only the assignee gate applies (no domain check); another wolf's item is refused, notes excepted
    expect((await call(B, "PATCH", `/${mine}`, { stage: "approved" })).status).toBe(403);
    expect((await call(B, "POST", `/${mine}/graduate`)).status).toBe(403);
    // create: foreign assignee, foreign domain
    const foreign = await call(A, "POST", "", { ...feature, assignee: "wb" });
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as { error: string }).error).toContain("only the owner can assign one to another wolf");
    expect((await call(A, "POST", "", { ...feature, domain: "other" })).status).toBe(403);
    // an item in A's domain assigned to a wolf A does not own is read-only to A
    const op = ((await (await call(OP_TOKEN, "POST", "", { ...feature, assignee: "wb" })).json()) as { id: string }).id;
    expect((await call(A, "GET", `/${op}`)).status).toBe(200);
    expect((await call(A, "PATCH", `/${op}`, { stage: "approved" })).status).toBe(403);
    expect((await call(A, "POST", `/${op}/graduate`)).status).toBe(403);
  });

  it("whitelist: no DELETE, no unknown paths; malformed ids and bodies are 400", async () => {
    const { call, A, hub } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    expect((await call(A, "DELETE", `/${id}`)).status).toBe(400);
    expect((await call(A, "GET", `/${id}/extra/segments`)).status).toBe(404);
    expect((await call(A, "GET", "/not-an-id")).status).toBe(400);
    expect((await call(A, "POST", "", { kind: "feature" })).status).toBe(400);
    expect((await call(A, "PATCH", `/${id}`, { bogus: 1 })).status).toBe(400);
    expect((await fetch(`${hub.url}/v1/workapi/other`, { headers: { Authorization: `Bearer ${A}` } })).status).toBe(404);
    expect((await fetch(`${hub.url}/v1/workapi/other`, { headers: { "X-API-Key": A } })).status).toBe(401); // the key header only works under /work
  });

  it("a write resent with the same Idempotency-Key gets the first answer and is not applied again, also after a restart", async () => {
    const { hub, A } = await rig();
    const keyed = (url: string, key: string, method: string, path: string, body: unknown) =>
      fetch(`${url}/v1/workapi/work${path}`, { method, headers: { "X-API-Key": A, "Idempotency-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const first = await keyed(hub.url, "k-create-1", "POST", "", feature);
    expect(first.status).toBe(201);
    const { id } = (await first.json()) as { id: string };
    const again = await keyed(hub.url, "k-create-1", "POST", "", feature);
    expect(again.status).toBe(201);
    expect(((await again.json()) as { id: string }).id).toBe(id);
    expect((await keyed(hub.url, "k-note-1", "PATCH", `/${id}`, { note: "only-once-marker" })).status).toBe(200);

    const dataDir = hub.dataDir;
    await servers.pop()!.close();
    const hub2 = await createRaw({ dataDir });
    servers.push(hub2);
    expect((await keyed(hub2.url, "k-note-1", "PATCH", `/${id}`, { note: "only-once-marker" })).status).toBe(200);
    // a key the hub cannot store is refused, not silently ignored (the write would then not be deduplicated)
    expect((await keyed(hub2.url, "bad key with spaces", "POST", "", feature)).status).toBe(400);
    // a read never uses a key, so a malformed one on a GET is ignored, not refused
    expect((await fetch(`${hub2.url}/v1/workapi/work/${id}`, { headers: { "X-API-Key": A, "Idempotency-Key": "bad key with spaces" } })).status).toBe(200);
    const list = (await (await fetch(`${hub2.url}/v1/workapi/work?domain=personal`, { headers: { "X-API-Key": A } })).json()) as { items: { id: string }[] };
    expect(list.items.map((i) => i.id)).toEqual([id]);
    const got = await (await fetch(`${hub2.url}/v1/workapi/work/${id}`, { headers: { "X-API-Key": A } })).text(); // a note is a Record line now (F7-4)
    expect(got.split("only-once-marker").length - 1).toBe(1);
  });

  it("a torn last line of the key store (a crash mid-append) is skipped: earlier keys still dedup and new keys are stored", async () => {
    const { hub, A } = await rig();
    const keyed = (url: string, key: string, body: unknown) =>
      fetch(`${url}/v1/workapi/work`, { method: "POST", headers: { "X-API-Key": A, "Idempotency-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const id = ((await (await keyed(hub.url, "k-a", feature)).json()) as { id: string }).id;
    const dataDir = hub.dataDir;
    await servers.pop()!.close();
    appendFileSync(join(dataDir, "link", "work-idempotency.jsonl"), '{"k":"torn');
    const hub2 = await createRaw({ dataDir });
    servers.push(hub2);
    expect(((await (await keyed(hub2.url, "k-a", feature)).json()) as { id: string }).id).toBe(id);
    const id2 = ((await (await keyed(hub2.url, "k-b", { ...feature, title: "Second" })).json()) as { id: string }).id;
    await servers.pop()!.close();
    const hub3 = await createRaw({ dataDir });
    servers.push(hub3);
    expect(((await (await keyed(hub3.url, "k-b", { ...feature, title: "Second" })).json()) as { id: string }).id).toBe(id2);
    const list = (await (await fetch(`${hub3.url}/v1/workapi/work?domain=personal`, { headers: { "X-API-Key": A } })).json()) as { items: { id: string }[] };
    expect(list.items.map((i) => i.id).sort()).toEqual([id, id2].sort());
  });

  it("a key is remembered for 7 days whatever happens in between, and forgotten after", async () => {
    const { hub, A } = await rig();
    const dataDir = hub.dataDir;
    await servers.pop()!.close();
    let t = Date.parse("2026-11-01T00:00:00Z");
    const day = 24 * 60 * 60 * 1000;
    const hubT = await createRaw({ dataDir, now: () => t });
    servers.push(hubT);
    const keyed = (key: string) =>
      fetch(`${hubT.url}/v1/workapi/work`, { method: "POST", headers: { "X-API-Key": A, "Idempotency-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(feature) });
    const id = ((await (await keyed("k-old")).json()) as { id: string }).id;
    t += 6 * day;
    expect(((await (await keyed("k-old")).json()) as { id: string }).id).toBe(id);
    t += 2 * day;
    expect(((await (await keyed("k-old")).json()) as { id: string }).id).not.toBe(id);
  });

  const keyedPost = (url: string, token: string, key: string, body: unknown, path = "", method = "POST", extra: Record<string, string> = {}) =>
    fetch(`${url}/v1/workapi/work${path}`, { method, headers: { "X-API-Key": token, "Idempotency-Key": key, "Content-Type": "application/json", ...extra }, body: JSON.stringify(body) });
  const listIds = async (url: string, token: string) =>
    ((await (await fetch(`${url}/v1/workapi/work?domain=personal`, { headers: { "X-API-Key": token } })).json()) as { items: { id: string }[] }).items.map((i) => i.id);

  it("the same key and the same body replays the first answer whatever the key order of the body", async () => {
    const { hub, A } = await rig();
    const id = ((await (await keyedPost(hub.url, A, "k-r", feature)).json()) as { id: string }).id;
    const reordered = Object.fromEntries(Object.entries(feature).reverse());
    const again = await keyedPost(hub.url, A, "k-r", reordered);
    expect(again.status).toBe(201);
    expect(((await again.json()) as { id: string }).id).toBe(id);
    expect(await listIds(hub.url, A)).toEqual([id]);
  });

  it("the same key with a different body is 422 idempotency_mismatch and applies nothing", async () => {
    const { hub, A } = await rig();
    const id = ((await (await keyedPost(hub.url, A, "k-m", feature)).json()) as { id: string }).id;
    const clash = await keyedPost(hub.url, A, "k-m", { ...feature, title: "Another" });
    expect(clash.status).toBe(422);
    expect(((await clash.json()) as { code: string }).code).toBe("idempotency_mismatch");
    expect(await listIds(hub.url, A)).toEqual([id]); // no second item
    // the first answer is still what the key replays
    expect(((await (await keyedPost(hub.url, A, "k-m", feature)).json()) as { id: string }).id).toBe(id);
  });

  it("the same key and body on a different path is 422 idempotency_mismatch", async () => {
    const { hub, A } = await rig();
    const id = ((await (await keyedPost(hub.url, A, "k-p", feature)).json()) as { id: string }).id;
    const id2 = ((await (await keyedPost(hub.url, A, "k-p2", { ...feature, title: "Two" })).json()) as { id: string }).id;
    expect((await keyedPost(hub.url, A, "k-pp", { note: "n" }, `/${id}`, "PATCH")).status).toBe(200);
    const other = await keyedPost(hub.url, A, "k-pp", { note: "n" }, `/${id2}`, "PATCH");
    expect(other.status).toBe(422);
    expect(((await other.json()) as { code: string }).code).toBe("idempotency_mismatch");
  });

  it("a single-op PATCH and a batch PATCH (ops) each replay once and refuse a changed body with 422", async () => {
    const { hub, A } = await rig();
    const id = ((await (await keyedPost(hub.url, A, "k-c", feature)).json()) as { id: string }).id;
    const noteCount = async (text: string) => {
      const got = await (await fetch(`${hub.url}/v1/workapi/work/${id}`, { headers: { "X-API-Key": A } })).text();
      return got.split(text).length - 1;
    };
    for (const [key, body, other, text] of [
      ["k-single", { note: "single-once" }, { note: "single-changed" }, "single-once"],
      ["k-batch", { ops: [{ note: "batch-once" }, { title: "T2" }] }, { ops: [{ note: "batch-changed" }] }, "batch-once"],
    ] as const) {
      expect((await keyedPost(hub.url, A, key, body, `/${id}`, "PATCH")).status).toBe(200);
      expect((await keyedPost(hub.url, A, key, body, `/${id}`, "PATCH")).status).toBe(200);
      expect(await noteCount(text)).toBe(1);
      const clash = await keyedPost(hub.url, A, key, other, `/${id}`, "PATCH");
      expect(clash.status).toBe(422);
      expect(await noteCount("note" in other ? other.note : other.ops[0]!.note)).toBe(0);
    }
  });

  it("a record without a hash (written by an older hubd) replays and never mismatches", async () => {
    const { hub, A } = await rig();
    const dataDir = hub.dataDir;
    await servers.pop()!.close();
    // seed the legacy line before the hub starts: the key is scoped by the acting wolf kind and name
    mkdirSync(join(dataDir, "link"), { recursive: true });
    writeFileSync(join(dataDir, "link", "work-idempotency.jsonl"), JSON.stringify({ k: JSON.stringify(["wolf", "wa", "k-legacy"]), s: 201, b: { id: "legacy-answer" }, t: Date.now() }) + "\n");
    const hub2 = await createRaw({ dataDir });
    servers.push(hub2);
    const legacy = await keyedPost(hub2.url, A, "k-legacy", { ...feature, title: "Whatever" });
    expect(legacy.status).toBe(201);
    expect(await legacy.json()).toEqual({ id: "legacy-answer" });
  });

  it("a key is scoped by the acting wolf, not the token: a re-paired token replays, another wolf does not", async () => {
    const { hub, A, reg } = await rig();
    const id = ((await (await keyedPost(hub.url, A, "k-s", feature)).json()) as { id: string }).id;
    // a second token for the same host (a re-pair, or the hub moved: tokens are not exported)
    const A2 = "second-token-for-hA";
    const dataDir = hub.dataDir;
    const tokFile = tokensFile(dataDir);
    const store = JSON.parse(readFileSync(tokFile, "utf8")) as { tokens: Record<string, unknown>[] };
    store.tokens.push({ id: "tok-second-hA", hash: createHash("sha256").update(A2).digest("hex"), label: "second", kind: "worker", hostId: "hA", owner: store.tokens[0]!.owner, createdAt: new Date().toISOString() });
    await servers.pop()!.close();
    writeFileSync(tokFile, JSON.stringify(store));
    const hub2 = await createRaw({ dataDir });
    servers.push(hub2);
    expect(((await (await keyedPost(hub2.url, A2, "k-s", feature)).json()) as { id: string }).id).toBe(id);
    // another wolf (host hB) with the same key and body gets its own answer, not wa's
    await fetch(`${hub2.url}/v1/registry/domains`, { method: "POST", headers: { "Content-Type": "application/json", ...OP }, body: JSON.stringify({ name: "other" }) }).catch(() => {});
    const B = workerTokenFor("hB");
    const own = await keyedPost(hub2.url, B, "k-s", { ...feature, domain: "other", assignee: "wb" });
    expect(own.status).toBe(201);
    expect(((await own.json()) as { id: string }).id).not.toBe(id);
    void reg;
  });

  it("the key file is 0600 and an existing wider file is tightened on start", async () => {
    const { hub, A } = await rig();
    await keyedPost(hub.url, A, "k-mode", feature);
    const file = join(hub.dataDir, "link", "work-idempotency.jsonl");
    chmodSync(file, 0o644);
    const dataDir = hub.dataDir;
    await servers.pop()!.close();
    const hub2 = await createRaw({ dataDir });
    servers.push(hub2);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("the retention period is a hub setting", async () => {
    const { hub, A } = await rig();
    const dataDir = hub.dataDir;
    await servers.pop()!.close();
    let t = Date.parse("2026-11-01T00:00:00Z");
    const day = 24 * 60 * 60 * 1000;
    const hubT = await createRaw({ dataDir, now: () => t, idempotencyKeepMs: 2 * day });
    servers.push(hubT);
    const keyed = () => fetch(`${hubT.url}/v1/workapi/work`, { method: "POST", headers: { "X-API-Key": A, "Idempotency-Key": "k-short", "Content-Type": "application/json" }, body: JSON.stringify(feature) });
    const id = ((await (await keyed()).json()) as { id: string }).id;
    t += 1 * day;
    expect(((await (await keyed()).json()) as { id: string }).id).toBe(id);
    t += 2 * day;
    expect(((await (await keyed()).json()) as { id: string }).id).not.toBe(id);
  });

  // ── the per-wolf assignee gate: wa and wa2 share host hA; the owner is OP_TOKEN ──
  async function gateRig() {
    const r = await rig();
    await r.reg("/v1/registry/wolves", { name: "wa2", host: "hA", domains: ["personal"] });
    const as = (w: string, method: string, path: string, body?: unknown) => r.call(r.A, method, path, body, w);
    const owner = (method: string, path: string, body?: unknown) => r.call(OP_TOKEN, method, path, body);
    type Out = { id: string; error: string; item: { assignee: string }; reassigned?: { id: string; from: string; to: string }[]; assignedTo?: string };
    const json = async (x: Response) => (await x.json()) as Out;
    const mk = async (b: object) => (await json(await owner("POST", "", { domain: "personal", assignee: "wa", ...b }))).id;
    const who = async (id: string) => (await json(await owner("GET", `/${id}`))).item.assignee;
    return { ...r, as, owner, json, mk, who };
  }

  it("the owner assigns any item", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "loose", body: "x", assignee: "wb" });
    const o = await g.owner("PATCH", `/${id}`, { assignee: "wa" });
    expect(o.status).toBe(200);
    expect((await g.json(o)).item.assignee).toBe("wa");
  });

  it("a wolf hands off its own item and is then refused it", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "F", body: "x" });
    expect((await g.as("wa", "PATCH", `/${id}`, { assignee: "wa2" })).status).toBe(403); // a wolf files a request instead
    expect((await g.owner("PATCH", `/${id}`, { assignee: "wa2" })).status).toBe(200);
    const after = await g.as("wa", "PATCH", `/${id}`, { stage: "approved" });
    expect(after.status).toBe(403);
    expect((await g.json(after)).error).toBe("assigned to wa2; only wa2 or the owner can change it");
  });

  it("a wolf is refused another wolf's item on the same host, with the exact message", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "F", body: "x" });
    const r = await g.as("wa2", "PATCH", `/${id}`, { title: "mine now" });
    expect(r.status).toBe(403);
    expect((await g.json(r)).error).toBe("assigned to wa; only wa or the owner can change it");
  });

  it("graduate by a non-assignee is refused", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "F", body: "x" });
    expect((await g.as("wa2", "POST", `/${id}/graduate`)).status).toBe(403);
  });

  it("a note on another wolf's item is allowed, but a batch of a note plus another op is refused", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "F", body: "x" });
    expect((await g.as("wa2", "PATCH", `/${id}`, { note: "fyi" })).status).toBe(200);
    expect((await g.as("wa2", "PATCH", `/${id}`, { ops: [{ note: "fyi" }, { title: "x" }] })).status).toBe(403);
    expect((await g.as("wa2", "PATCH", `/${id}`, { ops: [{ note: "one" }, { note: "two" }] })).status).toBe(200);
  });

  it("any wolf replaces the Record section of another wolf's item; plan, full body and mixed batches stay gated", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "F", body: "the plan" });
    expect((await g.owner("PATCH", `/${id}`, { section: { name: "Plan", text: "the plan" } })).status).toBe(200);
    const rec = await g.as("wa2", "PATCH", `/${id}`, { section: { name: "Record", text: "### Decisions\n\n- one" } });
    expect(rec.status).toBe(200);
    const body = ((await (await g.as("wa2", "GET", `/${id}`)).json()) as { body: string }).body;
    expect(body).toContain("## Record\n\n### Decisions\n\n- one");
    expect(body).toContain("the plan");
    const refusal = "assigned to wa; only wa or the owner can change it";
    const plan = await g.as("wa2", "PATCH", `/${id}`, { section: { name: "Plan", text: "mine" } });
    expect(plan.status).toBe(403);
    expect((await g.json(plan)).error).toBe(refusal);
    expect((await g.as("wa2", "PATCH", `/${id}`, { body: "all mine" })).status).toBe(403);
    expect((await g.as("wa2", "PATCH", `/${id}`, { ops: [{ section: { name: "Record", text: "x" } }, { section: { name: "Plan", text: "mine" } }] })).status).toBe(403);
    // a ledger op beside a section is refused by the batch rule, never applied
    expect((await g.as("wa2", "PATCH", `/${id}`, { ops: [{ section: { name: "Record", text: "x" } }, { stage: "approved" }] })).status).toBe(400);
  });

  it("only the exact name \"Record\" opens the gate: other spellings and Record text with a Plan or Log heading are refused, the body unchanged", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "F", body: "the plan" });
    const bodyOf = async () => ((await (await g.as("wa", "GET", `/${id}`)).json()) as { body: string }).body;
    const before = await bodyOf();
    const attempts: Array<[string, { name: string; text: string }, number]> = [
      ["record", { name: "record", text: "x" }, 400],
      ["trailing space", { name: "Record ", text: "x" }, 400],
      ["RECORD", { name: "RECORD", text: "x" }, 400],
      ["## Plan in the text", { name: "Record", text: "x\n\n## Plan\n\nforged" }, 400],
      ["## Log in the text", { name: "Record", text: "x\n\n## Log\n\n- forged" }, 400],
    ];
    for (const [label, section, status] of attempts) {
      const r = await g.as("wa2", "PATCH", `/${id}`, { section });
      expect([label, r.status]).toEqual([label, status]);
      expect(await bodyOf()).toBe(before);
    }
  });

  it("a worker cannot write the Record of an archived item, held or not; the owner can; a note (a Record line now) is refused the same way", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "F", body: "x" });
    await g.owner("PATCH", `/${id}`, { stage: "archived" });
    const bodyOf = async () => ((await (await g.owner("GET", `/${id}`)).json()) as { body: string }).body;
    const before = await bodyOf();
    for (const wolf of ["wa", "wa2"]) {
      const r = await g.as(wolf, "PATCH", `/${id}`, { section: { name: "Record", text: "late" } });
      expect(r.status).toBe(409);
      expect(await g.json(r)).toEqual({ error: "item is archived; its Record is closed", code: "record_closed" });
    }
    expect(await bodyOf()).toBe(before);
    expect((await g.owner("PATCH", `/${id}`, { section: { name: "Record", text: "owner" } })).status).toBe(200);
    expect((await g.as("wa2", "PATCH", `/${id}`, { note: "fyi" })).status).toBe(409);
  });

  describe("recordAppend", () => {
    const line = (text: string, ids: string[], extra: object = {}) => ({ at: "2026-11-09T14:05:00.000Z", src: "w1", kind: "decision", text, ids, ...extra });
    async function recRig() {
      const g = await gateRig();
      const id = await g.mk({ kind: "task", title: "T", body: "the plan", successCriteria: "ok" });
      const append = (who: string, lines: object[], hdr: Record<string, string> = {}, extra: object = {}) =>
        fetch(`${g.hub.url}/v1/workapi/work/${id}`, { method: "PATCH", headers: { "X-API-Key": g.A, "X-Wolf": who, "Content-Type": "application/json", ...hdr }, body: JSON.stringify({ op: "recordAppend", lines, ...extra }) });
      const bodyOf = async () => ((await (await g.owner("GET", `/${id}`)).json()) as { body: string }).body;
      return { ...g, id, append, bodyOf };
    }

    it("two concurrent appends both survive in the stored line shape, a non-assignee may append, Plan and Notes stay", async () => {
      const r = await recRig();
      await r.owner("PATCH", `/${r.id}`, { section: { name: "Plan", text: "the plan" } });
      await r.owner("PATCH", `/${r.id}`, { section: { name: "Notes", text: "keep notes" } });
      const [a, b] = await Promise.all([r.append("wa2", [line("first", ["o1"])]), r.append("wa", [line("second", ["o2"], { kind: "finding" })])]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const body = await r.bodyOf();
      expect(body).toContain("- 14:05 [w1·decision] first <!-- src:o1 -->");
      expect(body).toContain("- 14:05 [w1·finding] second <!-- src:o2 -->");
      expect(body).toContain("## Record\n\n- 14:05");
      expect(body).toContain("keep notes");
      expect(body).toContain("the plan");
    });

    it("a same-key replay and a new key with the same ids both add nothing", async () => {
      const r = await recRig();
      const k = { "Idempotency-Key": "k-record-1" };
      expect((await r.append("wa", [line("once", ["o1"])], k)).status).toBe(200);
      expect((await r.append("wa", [line("once", ["o1"])], k)).status).toBe(200);
      expect((await r.append("wa", [line("again", ["o1"])], { "Idempotency-Key": "k-record-2" })).status).toBe(200);
      const body = await r.bodyOf();
      expect(body.match(/<!-- src:o1 -->/g)).toHaveLength(1);
      expect(body).not.toContain("again");
    });

    it("over the cap answers 409 log_full and leaves the body unchanged", async () => {
      const r = await recRig();
      for (let i = 0; i < 20; i++) expect((await r.append("wa", [line("x".repeat(230), [`a${i}`])])).status).toBe(200);
      const before = await r.bodyOf();
      const over = await r.append("wa", Array.from({ length: 20 }, (_, i) => line("y".repeat(230), [`b${i}`])));
      expect(over.status).toBe(409);
      expect(((await over.json()) as { code: string }).code).toBe("log_full");
      expect(await r.bodyOf()).toBe(before);
    });

    it("rejects a heading, a long text and an archived item, the body unchanged", async () => {
      const r = await recRig();
      expect((await r.append("wa", [line("## Plan\n\n## Plan", ["h1"])])).status).toBe(400);
      expect((await r.append("wa", [line("x".repeat(241), ["h2"])])).status).toBe(400);
      await r.owner("PATCH", `/${r.id}`, { stage: "archived" });
      const before = await r.bodyOf();
      const res = await r.append("wa2", [line("late", ["l1"])]);
      expect(res.status).toBe(409);
      expect(await r.bodyOf()).toBe(before);
    });

    it("keeps a cancelled item's Record open until it is archived (F7-10)", async () => {
      const r = await recRig();
      expect((await r.owner("PATCH", `/${r.id}`, { stage: "cancelled" })).status).toBe(200);
      const open = await r.owner("PATCH", `/${r.id}`, { ops: [{ op: "recordAppend", lines: [line("after cancel", ["c1"])] }] });
      expect(open.status).toBe(200);
      expect(await r.bodyOf()).toContain("after cancel");
      await r.owner("PATCH", `/${r.id}`, { stage: "archived" });
      const closed = await r.owner("PATCH", `/${r.id}`, { ops: [{ op: "recordAppend", lines: [line("after archive", ["c2"])] }] });
      expect(closed.status).toBe(409);
    });

    it("refuses an owner batch recordAppend on an archived item, the body unchanged", async () => {
      const r = await recRig();
      await r.owner("PATCH", `/${r.id}`, { stage: "archived" });
      const before = await r.bodyOf();
      const res = await r.owner("PATCH", `/${r.id}`, { ops: [{ op: "recordAppend", lines: [line("late", ["ob1"])] }, { op: "recordAppend", lines: [line("later", ["ob2"])] }] });
      expect(res.status).toBe(409);
      expect(await r.json(res)).toEqual({ error: "item is archived; its Record is closed", code: "record_closed" });
      expect(await r.bodyOf()).toBe(before);
    });

    it("rejects whitespace-only text and a line with no ids", async () => {
      const r = await recRig();
      expect((await r.append("wa", [line("   ", ["w1"])])).status).toBe(400);
      expect((await r.append("wa", [line("no ids", [])])).status).toBe(400);
      expect(await r.bodyOf()).not.toContain("no ids");
    });

    it("refuses a non-owner request mixing recordAppend with another op (guard)", async () => {
      const r = await recRig();
      const before = await r.bodyOf();
      const res = await r.as("wa", "PATCH", `/${r.id}`, { ops: [{ op: "recordAppend", lines: [line("mix", ["m1"])] }, { note: "n" }] });
      expect(res.status).toBe(400);
      expect(await r.bodyOf()).toBe(before);
    });

    it("fires no work.changed for a replay that adds nothing", async () => {
      const r = await recRig();
      const ev = await fetch(`${r.hub.url}/v1/events`, { headers: OP });
      const reader = ev.body!.getReader();
      const dec = new TextDecoder();
      let seen = "";
      const count = () => seen.split('"type":"work.changed"').length - 1;
      const until = async (n: number) => {
        const deadline = Date.now() + 3000;
        while (count() < n && Date.now() < deadline) seen += dec.decode((await reader.read()).value);
      };
      await r.append("wa", [line("one", ["n1"])]);
      await until(1);
      expect((await r.append("wa", [line("one", ["n1"])])).status).toBe(200); // replay: adds nothing
      // give a (wrong) replay event time to arrive, then check none did
      const timeout = new Promise<void>((res) => setTimeout(res, 400));
      await Promise.race([until(2), timeout]);
      expect(count()).toBe(1);
      await reader.cancel();
    });

    it("groups under a feature heading, creating it when absent", async () => {
      const g = await gateRig();
      const fid = await g.mk({ kind: "feature", title: "F", body: "x" });
      const send = (text: string, ids: string[], group: string) => g.as("wa2", "PATCH", `/${fid}`, { op: "recordAppend", group, lines: [line(text, ids)] });
      expect((await send("d1", ["g1"], "Decisions")).status).toBe(200);
      expect((await send("c1", ["g2"], "Changes")).status).toBe(200);
      expect((await send("d2", ["g3"], "Decisions")).status).toBe(200);
      const body = ((await (await g.owner("GET", `/${fid}`)).json()) as { body: string }).body;
      expect(body).toContain("### Decisions\n\n- 14:05 [w1·decision] d1 <!-- src:g1 -->\n- 14:05 [w1·decision] d2 <!-- src:g3 -->\n\n### Changes\n\n- 14:05 [w1·decision] c1");
    });

    it("fires work.changed", async () => {
      const r = await recRig();
      const ev = await fetch(`${r.hub.url}/v1/events`, { headers: OP });
      const reader = ev.body!.getReader();
      await r.append("wa", [line("live", ["e1"])]);
      let seen = "";
      const dec = new TextDecoder();
      const deadline = Date.now() + 3000;
      while (!seen.includes(r.id) && Date.now() < deadline) seen += dec.decode((await reader.read()).value);
      await reader.cancel();
      expect(seen).toContain('"type":"work.changed"');
      expect(seen).toContain(r.id);
    });
  });

  it("an unknown assign target is a 400 that names it, for the owner too", async () => {
    const g = await gateRig();
    const id = await g.mk({ kind: "feature", title: "F", body: "x" });
    for (const call of [() => g.owner("PATCH", `/${id}`, { assignee: "ghost" })]) {
      const r = await call();
      expect(r.status).toBe(400);
      expect((await g.json(r)).error).toContain("\"ghost\"");
    }
    expect(await g.who(id)).toBe("wa");
  });

  it("a wolf reassigns a child task it holds, and moves one to the Inbox with the assignee unchanged", async () => {
    const g = await gateRig();
    const feat = await g.mk({ kind: "feature", title: "F", body: "x" });
    const t1 = await g.mk({ kind: "task", title: "t1", partOf: feat, successCriteria: "ok" });
    const t2 = await g.mk({ kind: "task", title: "t2", partOf: feat, successCriteria: "ok" });
    expect((await g.owner("PATCH", `/${t1}`, { assignee: "wa2" })).status).toBe(200);
    expect(await g.who(t1)).toBe("wa2");
    const loose = await g.mk({ kind: "task", title: "loose", successCriteria: "ok" }); // lands in the domain's Inbox
    const inbox = ((await (await g.owner("GET", `/${loose}`)).json()) as { item: { partOf: string } }).item.partOf;
    const mv = await g.as("wa", "PATCH", `/${t2}`, { moveTo: inbox });
    expect(mv.status).toBe(200);
    expect((await g.json(mv)).reassigned).toBeUndefined();
    expect(await g.who(t2)).toBe("wa");
  });

  it("moving a task under another wolf's feature hands it to that wolf and says so", async () => {
    const g = await gateRig();
    const featX = await g.mk({ kind: "feature", title: "X's", body: "x", assignee: "wa2" });
    const t = await g.mk({ kind: "task", title: "t", successCriteria: "ok" });
    const mv = await g.as("wa", "PATCH", `/${t}`, { moveTo: featX });
    expect(mv.status).toBe(200);
    expect((await g.json(mv)).reassigned).toEqual([{ id: t, from: "wa", to: "wa2" }]);
    expect(await g.who(t)).toBe("wa2");
    // the handoff is on the ledger as a work.assigned event for the task
    const events = readFileSync(workLedgerFile(hubRoots(g.hub.dataDir)), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; id: string; assignee?: string });
    expect(events.filter((e) => e.type === "work.assigned" && e.id === t).map((e) => e.assignee)).toEqual(["wa2"]);
  });

  it("an owner feature assign cascades to all open children, skipping shipped and archived", async () => {
    const g = await gateRig();
    const feat = await g.mk({ kind: "feature", title: "F", body: "x" });
    const task = (title: string, assignee = "wa") => g.mk({ kind: "task", title, partOf: feat, successCriteria: "ok", assignee });
    const mine = await task("mine");
    const theirs = await task("theirs", "wa2");
    const done = await task("done");
    const arch = await task("arch");
    await g.owner("PATCH", `/${done}`, { stage: "shipped" });
    await g.owner("PATCH", `/${arch}`, { stage: "archived" });
    expect((await g.owner("PATCH", `/${feat}`, { assignee: "wb" })).status).toBe(200);
    expect([await g.who(feat), await g.who(mine), await g.who(theirs), await g.who(done), await g.who(arch)]).toEqual(["wb", "wb", "wb", "wa", "wa"]);
  });

  it("a worker feature assign cascades only to the children it holds, leaving others alone", async () => {
    const g = await gateRig();
    const feat = await g.mk({ kind: "feature", title: "F", body: "x" });
    const mine = await g.mk({ kind: "task", title: "mine", partOf: feat, successCriteria: "ok" });
    const theirs = await g.mk({ kind: "task", title: "theirs", partOf: feat, successCriteria: "ok", assignee: "wa2" });
    const refused = await g.as("wa", "PATCH", `/${feat}`, { assignee: "wb" });
    expect(refused.status).toBe(403);
    expect((await g.json(refused)).error).toBe("file an approval request (POST /work/:id/requests)");
    expect([await g.who(feat), await g.who(mine), await g.who(theirs)]).toEqual(["wa", "wa", "wa2"]);
  });

  it("the workspace gates decide approval: none lets the role act directly, owner keeps the request", async () => {
    const g = await gateRig();
    const setGates = (gates: object) => g.reg("/v1/workspaces/personal", { settings: { gates } }, "PATCH");
    const a1 = await g.mk({ kind: "task", title: "a1", successCriteria: "ok" });
    expect((await g.as("wa", "PATCH", `/${a1}`, { stage: "archived" })).status).toBe(403); // default gates: owner
    expect((await setGates({ graduate: "owner", archive: "none", reassign: "none" })).status).toBe(200);
    expect((await g.as("wa", "PATCH", `/${a1}`, { stage: "archived" })).status).toBe(200); // archive: none, write-items is enough
    const t = await g.mk({ kind: "task", title: "t", successCriteria: "ok" });
    expect((await g.as("wa", "PATCH", `/${t}`, { assignee: "wa2" })).status).toBe(403); // reassign: none still needs the assign permission, which a contributor lacks
    expect((await g.as("wa", "PATCH", `/${t}`, { assignee: "wa2" }).then(g.json)).error).toContain("assign");
    const pack = await fetch(g.hub.url + "/v1/pack", { headers: OP });
    await fetch(g.hub.url + "/v1/pack", { method: "PATCH", headers: { "Content-Type": "application/json", "If-Match": pack.headers.get("etag")!, ...OP }, body: JSON.stringify({ patch: { wolves: { wa: { roles: { personal: "owner-assistant" } } } } }) });
    expect((await g.as("wa", "PATCH", `/${t}`, { assignee: "wa2" })).status).toBe(200);
    expect(await g.who(t)).toBe("wa2");
    expect((await setGates({ graduate: "owner", archive: "owner", reassign: "owner" })).status).toBe(200);
    const b = await g.mk({ kind: "task", title: "b", successCriteria: "ok", assignee: "wa" });
    expect((await g.as("wa", "PATCH", `/${b}`, { stage: "archived" })).status).toBe(403);
  });

  it("a feature assign whose cascade fails changes nothing", async () => {
    const g = await gateRig();
    const feat = await g.mk({ kind: "feature", title: "F", body: "x" });
    const kids = [await g.mk({ kind: "task", title: "a", partOf: feat, successCriteria: "ok" }), await g.mk({ kind: "task", title: "b", partOf: feat, successCriteria: "ok" })];
    // fails after the feature and the children were assigned in the in-memory fold, before anything reaches the real ledger
    expect(() => applyOps(hubRoots(g.hub.dataDir), feat, [{ op: "assign", to: "wb" }], { afterStaged: () => { throw new Error("boom"); } })).toThrow("boom");
    expect([await g.who(feat), await g.who(kids[0]!), await g.who(kids[1]!)]).toEqual(["wa", "wa", "wa"]);
  });

  it("creating under another wolf's feature inherits that wolf; creating loose for another wolf is refused", async () => {
    const g = await gateRig();
    const featX = await g.mk({ kind: "feature", title: "X's", body: "x", assignee: "wa2" });
    const made = await g.json(await g.as("wa", "POST", "", { kind: "task", domain: "personal", title: "N", assignee: "wa", partOf: featX, successCriteria: "ok" }));
    expect(made.item.assignee).toBe("wa2");
    expect(made.assignedTo).toBe("wa2");
    expect((await g.as("wa", "POST", "", { kind: "feature", domain: "personal", title: "L", assignee: "wa2", body: "x" })).status).toBe(403);
  });

  it("creating under a feature held by an unknown wolf is refused", async () => {
    const g = await gateRig();
    const featG = await g.mk({ kind: "feature", title: "Ghost's", body: "x", assignee: "ghost" });
    const r = await g.as("wa", "POST", "", { kind: "task", domain: "personal", title: "N", assignee: "wa", partOf: featG, successCriteria: "ok" });
    expect(r.status).toBe(400);
    expect((await g.json(r)).error).toContain("\"ghost\"");
  });

  it("an operator token is unrestricted over the whitelist", async () => {
    const { call, A } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    expect((await call(OP_TOKEN, "GET", `/${id}`)).status).toBe(200);
    expect((await call(OP_TOKEN, "GET", "")).status).toBe(200);
  });

  it("a read sees a criteria change written through the proxy, and a ledger replaced by tmp+rename (same size and mtime, new inode)", async () => {
    const { call, A, hub } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    expect(JSON.stringify(await (await call(A, "GET", `/${id}`)).json())).not.toContain("zzfreshzz");
    expect((await call(A, "PATCH", `/${id}`, { successCriteria: "zzfreshzz" })).status).toBe(200);
    expect(JSON.stringify(await (await call(A, "GET", `/${id}`)).json())).toContain("zzfreshzz");
    // replace the ledger file with an equal-size copy that differs in content, keeping mtime: only the inode tells
    const file = workLedgerFile(hubRoots(hub.dataDir));
    const pinned = new Date("2026-11-01T00:00:00Z");
    utimesSync(file, pinned, pinned);
    expect(JSON.stringify(await (await call(A, "GET", `/${id}`)).json())).toContain("zzfreshzz"); // caches the state under the pinned mtime
    const tmpFile = `${file}.swap`;
    writeFileSync(tmpFile, readFileSync(file, "utf-8").replace("zzfreshzz", "yyswapyyy"));
    utimesSync(tmpFile, pinned, pinned);
    renameSync(tmpFile, file);
    const body = JSON.stringify(await (await call(A, "GET", `/${id}`)).json());
    expect(body).toContain("yyswapyyy");
    expect(body).not.toContain("zzfreshzz");
  });

  it("a GET whose client hangs up before the answer neither wedges nor crashes the hub", async () => {
    const { call, A, hub } = await rig();
    const id = ((await (await call(A, "POST", "", feature)).json()) as { id: string }).id;
    const port = Number(new URL(hub.url).port);
    for (let i = 0; i < 20; i++) {
      const s = connect(port, "127.0.0.1");
      s.on("error", () => undefined);
      s.write(`GET /v1/workapi/work/${id} HTTP/1.1\r\nHost: x\r\nX-API-Key: ${A}\r\n\r\n`);
      s.destroy(); // gone before the hub can answer
    }
    const r = await call(A, "GET", `/${id}`); // a normal client is still served in full
    expect(r.status).toBe(200);
    expect(((await r.json()) as { item: { id: string } }).item.id).toBe(id);
  });
});
