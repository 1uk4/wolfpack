/** Owner KB management: retire, move, delete, restore, history (work-wolfpack-O8OuSQ8; design 09 §11). */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ledgerFile } from "@wolfpack/kb-store/shared";
import { readSections, writeSections } from "@wolfpack/kb-curate/librarian";
import { createTokenStore } from "../auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { recoverKbCommit } from "./kb-commits.js";
import { hubRoots } from "../../ports/layout.js";
import { seedTokens } from "../../testing/tokens.js";
import { writeTestPack } from "../../testing/fixture.js";

const dirs: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const A = "kb-alpha-aaaaaaa";
const B = "kb-alpha-bbbbbbb";
const C = "kb-alpha-ccccccc";
const entry = (id: string, extra = "", domain = "alpha") => `---\nid: ${id}\ntitle: "T ${id}"\ndomain: ${domain}\n${extra}---\n\n# T ${id}\n\nBody of ${id}.\n`;
const S1 = "sec-alpha-111111";
const S2 = "sec-alpha-222222";
const sec = (id: string, entryIds: string[]) => ({
  id,
  domain: "alpha",
  parent: null,
  depth: 0,
  label: id,
  title: id,
  centroid: [1, 0],
  memberCount: entryIds.length,
  childIds: [],
  summary: "",
  summaryHash: "",
  dirty: false,
  memberCountAtLastLabel: 0,
  created: "2026-10-01T00:00:00.000Z",
  updated: "2026-10-01T00:00:00.000Z",
  entryIds,
});

async function start() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-kbmanage-"));
  dirs.push(dir);
  const dom = join(dir, "kb", "base", "domains", "alpha");
  mkdirSync(join(dom, "entries"), { recursive: true });
  writeTestPack(dir, { alpha: { label: "Alpha" }, beta: { label: "Beta" } });
  writeFileSync(join(dom, "entries", `${A}.md`), entry(A));
  writeFileSync(join(dom, "entries", `${B}.md`), entry(B, "anchor: subject-x\n"));
  seedTokens(dir);
  let armed = false;
  const hub = await createHubServer({
    dataDir: dir,
    port: 0,
    kbPollMs: 0,
    kbSettleMs: -1,
    kbFaults: {
      at: (s) => {
        if (armed && s === "ledger") throw new Error("boom");
      },
      crash: true,
    },
  });
  hubs.push(hub);
  const s = createTokenStore(dir);
  const mk = (owner: boolean) => {
    const r = s.redeem(s.mintPairingCode({ kind: "console" }).code, owner ? "boss" : "guest", "console");
    if (owner) s.setOwner(r.tokenId, true);
    return { Authorization: `Bearer ${r.token}`, "Content-Type": "application/json" };
  };
  const owner = mk(true);
  const guest = mk(false);
  const post = (path: string, headers: Record<string, string>, body: unknown) => fetch(hub.url + path, { method: "POST", headers, body: JSON.stringify(body) });
  /** Preview, then confirm with the hashes the preview gave (what a client does). */
  const apply = async (verb: string, body: Record<string, unknown>) => {
    const first = await post(`/v1/kb/entries/${verb}`, owner, body);
    if (!first.ok) return first; // a refusal already shows at preview
    const pv = (await first.json()) as any;
    const expectMap = Object.fromEntries((pv.entries ?? []).map((e: any) => [e.id, e.hash]));
    return post(`/v1/kb/entries/${verb}`, owner, { ...body, confirm: true, expect: expectMap });
  };
  const ledger = () => (existsSync(ledgerFile(hub.roots)) ? readFileSync(ledgerFile(hub.roots), "utf8") : "");
  const managed = () =>
    ledger()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => e.t === "entry_managed");
  const walkAll = (root: string) => {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      if (!existsSync(d)) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else out[join(d, e.name)] = readFileSync(join(d, e.name), "utf8");
      }
    };
    walk(root);
    return out;
  };
  const tree = () => walkAll(join(dir, "kb", "base", "domains"));
  const ep = (id: string, d = "alpha") => join(dir, "kb", "base", "domains", d, "entries", `${id}.md`);
  return { hub, dir, dom, owner, guest, post, apply, ledger, managed, tree, ep, arm: () => (armed = true) };
}

describe("owner KB management", () => {
  it("refuses a non-owner token on every route, before the body is parsed", async () => {
    const t = await start();
    for (const verb of ["retire", "move", "delete", "restore"]) {
      expect((await t.post(`/v1/kb/entries/${verb}`, t.guest, { ids: [A], id: A, from: "retired", reason: "r", confirm: true, expect: {} })).status, verb).toBe(
        403,
      );
      expect((await t.post(`/v1/kb/entries/${verb}`, t.guest, { nonsense: true })).status, `${verb} invalid body`).toBe(403);
    }
    expect((await fetch(`${t.hub.url}/v1/kb/entries/${A}/history`, { headers: t.guest })).status).toBe(403);
    expect(existsSync(join(t.dom, "retired"))).toBe(false);
    expect(t.ledger()).toBe("");
  });

  it("a preview writes nothing, names the files and hashes, and a confirm without the expected hashes is refused", async () => {
    const t = await start();
    const before = t.tree();
    const res = await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "stale" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("preview");
    expect(body.files.map((f: any) => `${f.op} ${f.path}`)).toEqual(expect.arrayContaining([`delete entries/${A}.md`, `create retired/${A}.md`]));
    expect(body.entries[0].restoreFrom).toMatch(new RegExp(`^versions/${A}/.+-retired\\.md$`));
    expect(body.entries[0].hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(t.tree()).toEqual(before);
    expect(t.ledger()).toBe("");
    expect((await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "  " })).status).toBe(400);
    expect((await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "r", confirm: true })).status).toBe(400); // no expect
    expect(t.tree()).toEqual(before);
  });

  it("a write between preview and confirm is refused as changed_since_preview and the edit survives", async () => {
    const t = await start();
    const pv = (await (await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "r" })).json()) as any;
    const edited = entry(A, "summary: curator edit\n");
    writeFileSync(t.ep(A), edited);
    const res = await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "r", confirm: true, expect: { [A]: pv.entries[0].hash } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error.details.kind).toBe("changed_since_preview");
    expect(readFileSync(t.ep(A), "utf8")).toBe(edited);
    expect(t.ledger()).toBe("");
  });

  it("retire then restore: one audited batch each, and restore from retired returns the exact prior bytes", async () => {
    const t = await start();
    const original = readFileSync(t.ep(A), "utf8");
    const done = await t.apply("retire", { ids: [A], reason: "stale claim" });
    expect(done.status).toBe(200);
    const rev = ((await done.json()) as any).entries[0].restoreFrom as string;
    expect(existsSync(t.ep(A))).toBe(false);
    expect(readFileSync(join(t.dom, rev), "utf8")).toBe(original);
    expect(t.managed()).toHaveLength(1);
    expect(t.managed()[0]).toMatchObject({ action: "retire", entryId: A, reason: "stale claim", revision: rev });
    expect(t.managed()[0].actor).toMatch(/^operator:/);

    const back = await t.apply("restore", { id: A, from: "retired", reason: "was right after all" });
    expect(back.status).toBe(200);
    expect(readFileSync(t.ep(A), "utf8")).toBe(original); // exact bytes, never a live entry that says status: retired
    expect(existsSync(join(t.dom, "retired", `${A}.md`))).toBe(false);
    expect(t.managed().map((e) => e.action)).toEqual(["retire", "restore"]);
    expect(t.managed()[1]).toMatchObject({ entryId: A, reason: "was right after all" });
    const hist = (await (await fetch(`${t.hub.url}/v1/kb/entries/${A}/history`, { headers: t.owner })).json()) as any;
    expect(hist.state).toBe("live");
    expect(hist.events.filter((e: any) => e.t === "entry_managed").map((e: any) => e.action)).toEqual(["retire", "restore"]);
  });

  it("refuses with a typed error: anchored retire, id clash and anchor clash on restore", async () => {
    const t = await start();
    const anchored = await t.apply("retire", { ids: [B], reason: "r" });
    expect(anchored.status).toBe(409);
    expect(((await anchored.json()) as any).error.details.kind).toBe("anchored");
    expect(existsSync(t.ep(B))).toBe(true);

    expect((await t.apply("retire", { ids: [B], force: true, reason: "r" })).status).toBe(200);
    writeFileSync(t.ep(C), entry(C, "anchor: subject-x\n"));
    const clash = await t.apply("restore", { id: B, from: "retired", reason: "r" });
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as any).error.details.kind).toBe("anchor_clash");

    const v = (await (await t.apply("retire", { ids: [A], reason: "r" })).json()) as any;
    writeFileSync(t.ep(A), entry(A));
    const idc = await t.apply("restore", { id: A, from: v.entries[0].restoreFrom.split("/")[2].slice(0, -3), reason: "r" });
    expect(idc.status).toBe(409);
    expect(((await idc.json()) as any).error.details.kind).toBe("id_clash");
  });

  it("delete purges only a retired entry, and restoring from its purged snapshot returns the original live bytes", async () => {
    const t = await start();
    const original = readFileSync(t.ep(A), "utf8");
    expect((await t.apply("delete", { ids: [A], reason: "r" })).status).toBe(409); // live, not retired
    await t.apply("retire", { ids: [A], reason: "old" });
    const del = (await (await t.apply("delete", { ids: [A], reason: "purge" })).json()) as any;
    expect(existsSync(join(t.dom, "retired", `${A}.md`))).toBe(false);
    const purged = del.entries[0].restoreFrom as string;
    expect(purged).toMatch(/-purged\.md$/);
    const back = await t.apply("restore", { id: A, from: purged.split("/")[2].slice(0, -3), reason: "undo purge" });
    expect(back.status).toBe(200);
    expect(readFileSync(t.ep(A), "utf8")).toBe(original);
    expect(t.managed().map((e) => e.action)).toEqual(["retire", "delete", "restore"]);
  });

  it("move within a workspace changes the section and the section membership; a move to the current section is no_change; a bad section id is refused", async () => {
    const t = await start();
    writeFileSync(t.ep(A), entry(A, `section: ${S1}\n`));
    writeSections(t.hub.roots, [sec(S1, [A]), sec(S2, [])] as never);
    expect((await t.apply("move", { id: A, toSection: S1, reason: "r" })).status).toBe(409);
    expect(((await (await t.apply("move", { id: A, toSection: S1, reason: "r" })).json()) as any).error.details.kind).toBe("no_change");
    expect((await t.post("/v1/kb/entries/move", t.owner, { id: A, toSection: "x\nanchor: evil", reason: "r" })).status).toBe(400);
    const ok = await t.apply("move", { id: A, toSection: S2, reason: "better home" });
    expect(ok.status).toBe(200);
    expect(readFileSync(t.ep(A), "utf8")).toContain(`section: ${S2}\n`);
    const tree = readSections(t.hub.roots);
    expect(tree.find((s) => s.id === S2)!.entryIds).toEqual([A]);
    expect(tree.find((s) => s.id === S1)?.entryIds ?? []).toEqual([]);
    expect(t.managed().at(-1)).toMatchObject({ action: "move", entryId: A, reason: "better home", to: S2 });
  });

  it("move to another workspace gets a new id, audits both ids, lists the links it breaks, and refuses an anchor clash", async () => {
    const t = await start();
    writeFileSync(t.ep(C), entry(C, "", "alpha").replace("Body of", `See [[${A}|T]]. Body of`));
    const NEW = "kb-beta-aaaaaaa";
    const pv = (await (await t.post("/v1/kb/entries/move", t.owner, { id: A, toDomain: "beta", reason: "wrong home" })).json()) as any;
    expect(pv.status).toBe("preview");
    expect(pv.brokenLinks).toEqual([C]);
    expect(existsSync(t.ep(NEW, "beta"))).toBe(false);
    const ok = await t.apply("move", { id: A, toDomain: "beta", reason: "wrong home" });
    expect(ok.status).toBe(200);
    expect(existsSync(t.ep(A))).toBe(false);
    expect(readFileSync(t.ep(NEW, "beta"), "utf8")).toContain(`id: ${NEW}\ntitle: "T ${A}"\ndomain: beta\n`);
    const lines = t.managed().filter((e) => e.action === "move");
    expect(lines.map((e) => ({ entryId: e.entryId, to: e.to, from: e.from }))).toEqual([
      { entryId: A, to: NEW, from: undefined },
      { entryId: NEW, to: undefined, from: A },
    ]);
    const hist = (await (await fetch(`${t.hub.url}/v1/kb/entries/${NEW}/history`, { headers: t.owner })).json()) as any;
    expect(hist.events.filter((e: any) => e.t === "entry_managed")).toHaveLength(2); // follows the mapping back to the old id

    mkdirSync(join(t.dir, "kb", "base", "domains", "beta", "entries"), { recursive: true });
    writeFileSync(t.ep("kb-beta-ddddddd", "beta"), entry("kb-beta-ddddddd", "anchor: subject-x\n", "beta"));
    const clash = await t.apply("move", { id: B, toDomain: "beta", reason: "r" });
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as any).error.details.kind).toBe("anchor_clash");
    expect(existsSync(t.ep(B))).toBe(true);
  });

  it.each(["retire", "delete", "restore"])("a crash mid-batch rolls the %s batch back on recovery", async (verb) => {
    const t = await start();
    if (verb !== "retire") await t.apply("retire", { ids: [A], reason: "setup" });
    const snap = t.tree();
    const ledgerSnap = t.ledger();
    const body = verb === "restore" ? { id: A, from: "retired", reason: "r" } : { ids: [A], reason: "r" };
    t.arm();
    const res = await t.apply(verb, body);
    expect(res.status).toBeGreaterThanOrEqual(500);
    recoverKbCommit(hubRoots(t.dir), t.dir);
    expect(t.tree()).toEqual(snap);
    expect(t.ledger()).toBe(ledgerSnap);
  });
});

describe("hub maintenance kb-retire route (decision 0003)", () => {
  it("dry run answers the preview and writes nothing; apply retires the entry; a non-owner is 403 and a bad body 400", async () => {
    const t = await start();
    const path = "/v1/hub/maintenance/kb-retire";
    expect((await t.post(path, t.guest, { ids: [A] })).status).toBe(403);
    expect((await t.post(path, t.owner, { ids: [], extra: 1 })).status).toBe(400);
    const dry = await t.post(path, t.owner, { ids: [A], dryRun: true });
    expect(dry.status).toBe(200);
    expect(await dry.json()).toMatchObject({ status: "preview", action: "retire", entries: [{ id: A, domain: "alpha" }] });
    expect(existsSync(t.ep(A))).toBe(true);
    const done = await t.post(path, t.owner, { ids: [A] });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ status: "applied", action: "retire" });
    expect(existsSync(t.ep(A))).toBe(false);
    expect(existsSync(join(t.dom, "retired", `${A}.md`))).toBe(true);
  });
});
