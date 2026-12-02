/** Owner KB management: retire, move, delete, restore, history (work-wolfpack-O8OuSQ8; design 09 §11). */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ledgerFile } from "@wolfpack/kb/shared";
import { createTokenStore } from "./auth.js";
import { createHubServer, type HubServer } from "./server.js";
import { recoverKbCommit } from "./kb-commits.js";
import { hubRoots } from "./layout.js";
import { seedTokens } from "./testing/tokens.js";

const dirs: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const A = "kb-alpha-aaaaaaa";
const B = "kb-alpha-bbbbbbb";
const entry = (id: string, extra = "") => `---\nid: ${id}\ntitle: "T ${id}"\ndomain: alpha\n${extra}---\n\n# T ${id}\n\nBody of ${id}.\n`;

async function start(faults?: Parameters<typeof createHubServer>[0]["kbFaults"]) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-kbmanage-"));
  dirs.push(dir);
  const dom = join(dir, "kb", "base", "domains", "alpha");
  mkdirSync(join(dom, "entries"), { recursive: true });
  writeFileSync(join(dir, "kb", "base", "domains.yaml"), "domains:\n  alpha:\n    label: Alpha\n  beta:\n    label: Beta\n");
  writeFileSync(join(dom, "entries", `${A}.md`), entry(A));
  writeFileSync(join(dom, "entries", `${B}.md`), entry(B, "anchor: subject-x\n"));
  seedTokens(dir);
  const hub = await createHubServer({ dataDir: dir, port: 0, kbPollMs: 0, kbSettleMs: -1, kbFaults: faults });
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
  const ledger = () => (existsSync(ledgerFile(hub.roots)) ? readFileSync(ledgerFile(hub.roots), "utf8") : "");
  const tree = () => {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(join(d, e.name)) : (out[join(d, e.name)] = readFileSync(join(d, e.name), "utf8")));
    };
    walk(dom);
    return out;
  };
  return { hub, dir, dom, owner, guest, post, ledger, tree };
}

describe("owner KB management", () => {
  it("refuses a non-owner token on every management route", async () => {
    const t = await start();
    const bodies: Record<string, unknown> = {
      retire: { ids: [A], reason: "r", confirm: true },
      move: { id: A, toSection: "s1", reason: "r", confirm: true },
      delete: { ids: [A], reason: "r", confirm: true },
      restore: { id: A, from: "retired", reason: "r", confirm: true },
    };
    for (const [verb, body] of Object.entries(bodies)) expect((await t.post(`/v1/kb/entries/${verb}`, t.guest, body)).status, verb).toBe(403);
    expect(existsSync(join(t.dom, "retired"))).toBe(false);
    expect(t.ledger()).toBe("");
  });

  it("a preview writes nothing and names the files, the sections and the restore revision", async () => {
    const t = await start();
    const before = t.tree();
    const res = await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "stale" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("preview");
    expect(body.files.map((f: any) => `${f.op} ${f.path}`)).toEqual(expect.arrayContaining([`delete entries/${A}.md`, `create retired/${A}.md`]));
    expect(body.entries[0].restoreFrom).toMatch(new RegExp(`^versions/${A}/.+-retired\\.md$`));
    expect(t.tree()).toEqual(before);
    expect(t.ledger()).toBe("");
    expect((await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "  " })).status).toBe(400);
  });

  it("retire, restore: one confirmed batch audited with actor and reason, and restore returns the exact prior bytes", async () => {
    const t = await start();
    const original = readFileSync(join(t.dom, "entries", `${A}.md`), "utf8");
    const done = await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "stale claim", confirm: true });
    expect(done.status).toBe(200);
    const rev = ((await done.json()) as any).entries[0].restoreFrom as string;
    expect(existsSync(join(t.dom, "entries", `${A}.md`))).toBe(false);
    expect(readFileSync(join(t.dom, rev), "utf8")).toBe(original);
    const managed = t.ledger().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.t === "entry_managed");
    expect(managed).toHaveLength(1);
    expect(managed[0]).toMatchObject({ action: "retire", entryId: A, reason: "stale claim", revision: rev });
    expect(managed[0].actor).toMatch(/^operator:/);

    const back = await t.post("/v1/kb/entries/restore", t.owner, { id: A, from: rev.split("/")[2].slice(0, -3), reason: "was right after all", confirm: true });
    expect(back.status).toBe(200);
    expect(readFileSync(join(t.dom, "entries", `${A}.md`), "utf8")).toBe(original);
    const restored = t.ledger().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.t === "entry_managed" && e.action === "restore");
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ entryId: A, reason: "was right after all" });
    const hist = (await (await fetch(`${t.hub.url}/v1/kb/entries/${A}/history`, { headers: t.owner })).json()) as any;
    expect(hist.state).toBe("live");
    expect(hist.events.filter((e: any) => e.t === "entry_managed").map((e: any) => e.action)).toEqual(["retire", "restore"]);
  });

  it("refuses with a typed error: anchored retire, id clash and anchor clash on restore", async () => {
    const t = await start();
    const anchored = await t.post("/v1/kb/entries/retire", t.owner, { ids: [B], reason: "r", confirm: true });
    expect(anchored.status).toBe(409);
    expect(((await anchored.json()) as any).details.kind).toBe("anchored");
    expect(existsSync(join(t.dom, "entries", `${B}.md`))).toBe(true);

    expect(((await (await t.post("/v1/kb/entries/retire", t.owner, { ids: [B], force: true, reason: "r", confirm: true })).json()) as any).status).toBe("applied");
    // a live entry takes the anchor, then restoring the retired anchored one clashes
    writeFileSync(join(t.dom, "entries", "kb-alpha-ccccccc.md"), entry("kb-alpha-ccccccc", "anchor: subject-x\n"));
    const clash = await t.post("/v1/kb/entries/restore", t.owner, { id: B, from: "retired", reason: "r", confirm: true });
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as any).details.kind).toBe("anchor_clash");

    // id clash: restore a version of A while A is live
    const v = (await (await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "r", confirm: true })).json()) as any;
    writeFileSync(join(t.dom, "entries", `${A}.md`), entry(A));
    const idc = await t.post("/v1/kb/entries/restore", t.owner, { id: A, from: v.entries[0].restoreFrom.split("/")[2].slice(0, -3), reason: "r", confirm: true });
    expect(idc.status).toBe(409);
    expect(((await idc.json()) as any).details.kind).toBe("id_clash");
  });

  it("delete purges only a retired entry and keeps a restorable versions/ snapshot", async () => {
    const t = await start();
    expect((await t.post("/v1/kb/entries/delete", t.owner, { ids: [A], reason: "r", confirm: true })).status).toBe(409);
    await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "old", confirm: true });
    const original = readdirSync(join(t.dom, "versions", A)).map((n) => readFileSync(join(t.dom, "versions", A, n), "utf8"))[0];
    const del = (await (await t.post("/v1/kb/entries/delete", t.owner, { ids: [A], reason: "purge", confirm: true })).json()) as any;
    expect(existsSync(join(t.dom, "retired", `${A}.md`))).toBe(false);
    expect(readFileSync(join(t.dom, del.entries[0].restoreFrom), "utf8")).toContain("status: retired");
    expect(original).toContain(`id: ${A}`);
  });

  it("a crash mid-batch rolls the whole management batch back on recovery", async () => {
    const t = await start({ at: (s) => { if (s === "ledger") throw new Error("boom"); }, crash: true });
    const before = t.tree();
    const res = await t.post("/v1/kb/entries/retire", t.owner, { ids: [A], reason: "r", confirm: true });
    expect(res.status).toBeGreaterThanOrEqual(500);
    recoverKbCommit(hubRoots(t.dir), t.dir);
    expect(t.tree()).toEqual(before);
    expect(t.ledger()).toBe("");
  });
});
