/** Registry: one-time seed, domains.yaml regeneration (parsed by the existing readers), create/retire wolf, claim release. */
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { appendWorkLedger, loadWorkState, stageWork } from "@wolfpack/kb/client";
import { createWork } from "@wolfpack/kb/client";
import { readDomainRegistry } from "@wolfpack/kb/shared";
import { createRegistry } from "./registry.js";
import { createHubServer as createRawHubServer, type HubServer } from "./server.js";
import { OP, seedTokens, workerHeaders } from "./testing/tokens.js";
import { domainsYamlFile, hubRoots, packFile, registryFile } from "./layout.js";
import { readPack, writePack } from "./pack-file.js";
import { FIXTURE_DOMAIN, seedFixture } from "./testing/fixture.js";

/** Wolves the tests act as: each has a worker token for its own host `h-<wolf>` (the wolf must be registered there, see `place`). */
const WOLVES = ["w1", "w2", "wolf-a", "unregistered"];
const createHubServer = (o: Parameters<typeof createRawHubServer>[0]) => (seedTokens(o.dataDir, WOLVES.map((w) => `h-${w}`)), createRawHubServer(o));
const as = (id: string, kind: "wolf" | "operator") => (kind === "operator" ? OP : workerHeaders(`h-${id}`));
const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const mkdir = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-registry-"));
  tmp.push(d);
  return d;
};
async function start(dir: string, registrySeed?: Parameters<typeof createHubServer>[0]["registrySeed"]) {
  const hub = await createHubServer({ dataDir: dir, registrySeed });
  servers.push(hub);
  const call = (method: string, path: string, body?: unknown, actor = OP) =>
    fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...actor }, body: body === undefined ? undefined : JSON.stringify(body) });
  /** Register `name` on its own host `h-<name>` (the host is created first). */
  const place = async (name: string, extra: Record<string, unknown> = {}) => {
    await call("POST", "/v1/registry/hosts", { name: `h-${name}` });
    return call("POST", "/v1/registry/wolves", { name, host: `h-${name}`, ...extra });
  };
  return { hub, call, place };
}
function fixtures() {
  const src = mkdir();
  const domainsText = stringify({ domains: { personal: { label: "Personal", description: "My life", created: "2026-01-02" }, wolfpack: { label: "Wolfpack", description: "The pack", created: "2026-01-03" } } });
  const domains = join(src, "domains.yaml");
  writeFileSync(domains, domainsText);
  const wolfA = join(src, "a.yaml");
  writeFileSync(wolfA, "name: alpha\ndomains: [personal, wolfpack]\ntools: [coding]\nworkspace: /tmp/x\ntiers:\n  fast: { model: m1 }\nruntime: pi-durable\n");
  const wolfB = join(src, "b.yaml");
  writeFileSync(wolfB, "name: beta\ndomains: [wolfpack]\n");
  writeFileSync(join(src, "devices.yaml"), "devices: [{name: laptop}]\n");
  return { domains, domainsText, wolfs: [wolfA, wolfB] };
}

describe("registry instances", () => {
  const sidecar = (dir: string) => join(dirname(packFile(dir)), "registry-instances.json");
  const row = (_host: string, wolf: string, path: string) => ({ workspace: "wp", wolf, path });

  it("keeps rows across a reload, loads an old registry.json without them, and writes nothing when a host reports the same rows again", async () => {
    const dir = mkdir();
    mkdirSync(dirname(registryFile(dir)), { recursive: true });
    writeFileSync(registryFile(dir), JSON.stringify({ version: 1, hosts: [], wolves: [], domains: [], subscriptions: [] }));
    const r1 = createRegistry({ dataDir: dir });
    expect(r1.instances()).toEqual([]);
    await r1.setInstances("box", [row("box", "a", "/p1")]);
    await r1.setInstances("box2", [{ ...row("box2", "a", "/p2"), manifestRef: ".wolfpack/workspace.yaml@abc1234" }]);
    const written = readFileSync(sidecar(dir), "utf8");
    await new Promise((r) => setTimeout(r, 30));
    await r1.setInstances("box", [row("box", "a", "/p1")]); // same rows: only seenAt moves, in memory
    expect(readFileSync(sidecar(dir), "utf8")).toBe(written);
    await r1.setInstances("box", [row("box", "a", "/p3")]);
    const r2 = createRegistry({ dataDir: dir });
    expect(r2.instances().map((i) => [i.id, i.path, i.manifestRef]).sort()).toEqual([["box2:a:wp", "/p2", ".wolfpack/workspace.yaml@abc1234"], ["box:a:wp", "/p3", undefined]]);
  });

  it("rolls the rows back when the write fails, so memory never runs ahead of disk, and prunes a retired wolf's rows", async () => {
    const dir = mkdir();
    mkdirSync(join(sidecar(dir) + ".tmp"), { recursive: true }); // the temp file path is a directory: every write fails
    const r = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {} });
    await expect(r.setInstances("box", [row("box", "a", "/p1")])).rejects.toBeTruthy();
    expect(r.instances()).toEqual([]);
    rmSync(sidecar(dir) + ".tmp", { recursive: true });
    await r.create("hosts", { name: "box" });
    await r.create("wolves", { name: "a", domains: [], host: "box" });
    await r.setInstances("box", [row("box", "a", "/p1")]);
    await r.retire("a");
    expect(r.instances()).toEqual([]);
  });

  it("moves an unreadable sidecar to .corrupt with a log line, and drops the rows of a removed wolf or host", async () => {
    const dir = mkdir();
    mkdirSync(dirname(sidecar(dir)), { recursive: true });
    writeFileSync(sidecar(dir), "{ not json");
    const logs: string[] = [];
    const r = createRegistry({ dataDir: dir, log: (m) => logs.push(m) });
    expect(r.instances()).toEqual([]);
    expect(existsSync(`${sidecar(dir)}.corrupt`)).toBe(true);
    expect(logs.join("\n")).toContain("registry-instances.json");
    await r.create("hosts", { name: "box" });
    await r.create("wolves", { name: "a", domains: [], host: "box" });
    await r.setInstances("box", [row("box", "a", "/p1"), row("box", "b", "/p2")]);
    await r.removeWolf("box", "a"); // the wolf left the host
    expect(r.instances().map((i) => i.wolf)).toEqual(["b"]);
    await r.remove("hosts", "box");
    expect(r.instances()).toEqual([]);
  });
});

describe("hub registry", () => {
  it("seeds once from domains.yaml and wolf.yaml files; devices.yaml is ignored; a restart does not re-seed", async () => {
    const f = fixtures();
    const dir = mkdir();
    const { hub, call } = await start(dir, { domainsYaml: f.domains, wolfYamls: f.wolfs });
    const wolves = ((await (await call("GET", "/v1/registry/wolves", undefined)).json()) as { wolves: { name: string; domains: string[]; status: string }[] }).wolves;
    expect(wolves.map((w) => w.name)).toEqual(["alpha", "beta"]);
    expect(wolves[0]).toMatchObject({ domains: ["personal", "wolfpack"], status: "active", workspace: "/tmp/x", tiers: { fast: { model: "m1" } } });
    const subs = ((await (await call("GET", "/v1/registry/subscriptions", undefined)).json()) as { subscriptions: unknown[] }).subscriptions;
    expect(subs).toHaveLength(3);
    expect(((await (await call("GET", "/v1/registry/hosts", undefined)).json()) as { hosts: unknown[] }).hosts).toEqual([]);
    // domains.yaml is generated from pack.yaml: the CLI-format source behind a header comment
    expect(readFileSync(domainsYamlFile(dir), "utf8")).toBe("# generated from pack.yaml \u2014 do not edit\n" + f.domainsText);
    expect(existsSync(registryFile(dir))).toBe(false); // the seed goes to the pack, not to registry.json
    expect(Object.keys((await readPack(dir))!.workspaces!)).toEqual(["personal", "wolfpack"]);
    await call("DELETE", "/v1/registry/wolves/beta");
    await hub.close();
    servers.pop();
    const again = await start(dir, { domainsYaml: f.domains, wolfYamls: f.wolfs });
    const names = ((await (await again.call("GET", "/v1/registry/wolves")).json()) as { wolves: { name: string }[] }).wolves.map((w) => w.name);
    expect(names).toEqual(["alpha"]);
  });

  it("seeded domains get their KB folder (existing INDEX.md untouched), so the KB sync route stops 404ing; a missing folder is healed at the next start", async () => {
    const f = fixtures();
    const dir = mkdir();
    const dom = (n: string) => join(hubRoots(dir).kbBase, "domains", n);
    mkdirSync(dom("wolfpack"), { recursive: true });
    writeFileSync(join(dom("wolfpack"), "INDEX.md"), "custom curated text\n");
    const first = await start(dir, { domainsYaml: f.domains, wolfYamls: f.wolfs });
    expect(existsSync(join(dom("personal"), "entries"))).toBe(true);
    expect(readFileSync(join(dom("personal"), "INDEX.md"), "utf8")).toBe("# personal\n\nNo entries yet.\n");
    expect(readFileSync(join(dom("wolfpack"), "INDEX.md"), "utf8")).toBe("custom curated text\n");
    expect((await first.call("GET", "/v1/kb/domains/personal/manifest")).status).toBe(200);
    await first.hub.close();
    servers.pop();
    rmSync(dom("personal"), { recursive: true, force: true });
    const again = await start(dir);
    expect(existsSync(join(dom("personal"), "entries"))).toBe(true);
    expect((await again.call("GET", "/v1/kb/domains/personal/manifest")).status).toBe(200);
  });

  it("an existing domain folder is left exactly as it was at start: no stub INDEX.md, no new files", () => {
    const f = fixtures();
    const dir = mkdir();
    const root = join(hubRoots(dir).kbBase, "domains", "personal");
    mkdirSync(join(root, "entries"), { recursive: true });
    writeFileSync(join(root, "entries", "x.md"), "curated entry\n");
    createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {}, seed: { domainsYaml: f.domains, wolfYamls: f.wolfs } });
    expect(existsSync(join(root, "INDEX.md"))).toBe(false);
    expect(readFileSync(join(root, "entries", "x.md"), "utf8")).toBe("curated entry\n");
  });

  it("a KB folder that cannot be created is logged with the domain name and startup still succeeds", () => {
    const f = fixtures();
    const dir = mkdir();
    const domains = join(hubRoots(dir).kbBase, "domains");
    mkdirSync(hubRoots(dir).kbBase, { recursive: true });
    writeFileSync(domains, "a file where the domains folder should be");
    const logs: string[] = [];
    createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: (m) => logs.push(m), seed: { domainsYaml: f.domains, wolfYamls: f.wolfs } });
    expect(logs.filter((l) => l.startsWith("hubd: could not create the KB folder for domain "))).toEqual([
      expect.stringMatching(/^hubd: could not create the KB folder for domain "personal": .+/),
      expect.stringMatching(/^hubd: could not create the KB folder for domain "wolfpack": .+/),
    ]);
  });

  it("without seed sources no pack file exists until the first write", async () => {
    const dir = mkdir();
    const { call } = await start(dir);
    expect(existsSync(packFile(dir))).toBe(false);
    expect(existsSync(domainsYamlFile(dir))).toBe(false);
    expect((await call("POST", "/v1/registry/domains", { name: "docs", label: "Docs", description: "Docs d" })).status).toBe(201);
    expect(existsSync(packFile(dir))).toBe(true);
    expect(existsSync(registryFile(dir))).toBe(false);
  });

  it("every write regenerates a domains.yaml the existing reader parses", async () => {
    const dir = mkdir();
    const { call } = await start(dir);
    await call("POST", "/v1/registry/domains", { name: "docs", label: "Docs", description: "All the docs", color: "#abc" });
    await call("POST", "/v1/registry/domains", { name: "ops", label: "Ops" });
    let reg = readDomainRegistry(hubRoots(dir).kbBase);
    expect(reg).toMatchObject({ docs: { label: "Docs", description: "All the docs", color: "#abc" }, ops: { label: "Ops" } });
    await call("PATCH", "/v1/registry/domains/ops", { description: "Operations" });
    await call("DELETE", "/v1/registry/domains/docs");
    reg = readDomainRegistry(hubRoots(dir).kbBase);
    expect(Object.keys(reg)).toEqual(["ops"]);
    expect(reg.ops?.description).toBe("Operations");
  });

  it("creating a domain makes its KB folder at once; bad names and duplicates are refused", async () => {
    const dir = mkdir();
    const { call } = await start(dir);
    expect((await call("POST", "/v1/registry/domains", { name: "docs", label: "Docs" })).status).toBe(201);
    const root = join(hubRoots(dir).kbBase, "domains", "docs");
    expect(existsSync(join(root, "entries"))).toBe(true);
    expect(existsSync(join(root, "INDEX.md"))).toBe(true);
    expect((await call("POST", "/v1/registry/domains", { name: "my-docs" })).status).toBe(400);
    expect(existsSync(join(hubRoots(dir).kbBase, "domains", "my-docs"))).toBe(false);
    expect((await call("POST", "/v1/registry/domains", { name: "docs" })).status).toBe(409);
  });

  it("a blocked KB folder gives a plain reason and records no domain", async () => {
    const dir = mkdir();
    const { call } = await start(dir);
    mkdirSync(join(hubRoots(dir).kbBase, "domains"), { recursive: true });
    writeFileSync(join(hubRoots(dir).kbBase, "domains", "docs"), "in the way");
    const r = await call("POST", "/v1/registry/domains", { name: "docs" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await r.json())).toMatch(/could not create the domain's KB folder: E/);
    const list = JSON.stringify(await (await call("GET", "/v1/registry/domains")).json());
    expect(list).not.toContain("\"docs\"");
  });

  it("deleting a domain that wolves subscribe to is 409 and names them; the KB folder is kept on delete", async () => {
    const dir = mkdir();
    const { call, place } = await start(dir);
    await call("POST", "/v1/registry/domains", { name: "docs" });
    await place("w1", { domains: ["docs"] });
    const r = await call("DELETE", "/v1/registry/domains/docs");
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: { details?: { wolves?: string } } }).error.details?.wolves).toBe("w1");
    await call("DELETE", "/v1/registry/subscriptions/w1:docs");
    expect((await call("DELETE", "/v1/registry/domains/docs")).status).toBe(200);
    expect(existsSync(join(hubRoots(dir).kbBase, "domains", "docs", "entries"))).toBe(true);
  });

  it("create wolf writes only the entry; writes by a wolf are 403; reads need a token", async () => {
    const dir = mkdir();
    const { call } = await start(dir);
    await call("POST", "/v1/registry/domains", { name: "docs" });
    expect((await call("POST", "/v1/registry/wolves", { name: "newbie", domains: ["docs"] }, as("w1", "wolf"))).status).toBe(403);
    expect((await call("POST", "/v1/registry/wolves", { name: "newbie", domains: ["docs"], host: "nohost" })).status).toBe(400);
    expect((await call("POST", "/v1/registry/wolves", { name: "newbie", domains: ["docs"] })).status).toBe(201);
    expect((await call("POST", "/v1/registry/subscriptions", { wolf: "newbie", domain: "docs" })).status).toBe(409);
    expect(existsSync(join(dir, "wolves"))).toBe(false);
    expect(((await (await call("GET", "/v1/registry/wolves/newbie")).json()) as { wolf: { status: string } }).wolf.status).toBe("active");
  });

  it("retire marks the wolf retired; there are no claims to release any more (F7-4)", async () => {
    const dir = mkdir();
    seedFixture(dir);
    const roots = hubRoots(dir);
    const mk = () => {
      const id = createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "t", assignee: "howler", successCriteria: "ok" } as never).id as string;
      stageWork(roots, id, "approved");
      return id;
    };
    mk();
    const { call, place } = await start(dir);
    await place("w1");
    const res = await call("POST", "/v1/registry/wolves/w1/retire");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { wolf: { status: string }; released: string[] };
    expect(body.wolf.status).toBe("retired");
    expect(body.released).toEqual([]);
    // a retired wolf's entry stays; a second retire is a no-op
    expect(((await (await call("POST", "/v1/registry/wolves/w1/retire")).json()) as { released: string[] }).released).toEqual([]);
    expect((await call("POST", "/v1/registry/wolves/ghost/retire")).status).toBe(404);
  });

  it("an invalid seed file fails startup with a clear error", async () => {
    const dir = mkdir();
    const bad = join(mkdir(), "w.yaml");
    writeFileSync(bad, "domains: [x]\n");
    await expect(createHubServer({ dataDir: dir, registrySeed: { wolfYamls: [bad] } })).rejects.toThrow(/seed wolf.yaml invalid/);
    // the failed start released the writer lock
    const { hub } = await start(dir);
    expect(hub.url).toBeTruthy();
  });

  it("restart regenerates a deleted or corrupted domains.yaml from pack.yaml", async () => {
    const dir = mkdir();
    const a = await start(dir);
    await a.call("POST", "/v1/registry/domains", { name: "docs", label: "Docs", description: "d" });
    const good = readFileSync(domainsYamlFile(dir), "utf8");
    await a.hub.close();
    servers.pop();
    rmSync(domainsYamlFile(dir));
    const b = await start(dir);
    expect(readFileSync(domainsYamlFile(dir), "utf8")).toBe(good);
    await b.hub.close();
    servers.pop();
    writeFileSync(domainsYamlFile(dir), "garbage: [");
    await start(dir);
    expect(readFileSync(domainsYamlFile(dir), "utf8")).toBe(good);
  });

  it("a corrupt registry.json fails startup with an error naming the file, and releases the lock", async () => {
    const dir = mkdir();
    mkdirSync(join(dir, "registry"), { recursive: true });
    writeFileSync(registryFile(dir), "{not json");
    await expect(createHubServer({ dataDir: dir })).rejects.toThrow(/registry\.json is not valid JSON/);
    rmSync(registryFile(dir));
    await start(dir);
  });

  it("memory follows disk when the domains.yaml regeneration fails; the next write or restart repairs it", async () => {
    const dir = mkdir();
    const logs: string[] = [];
    let fail = false;
    const real = (f: string, t: string) => {
      mkdirSync(join(f, ".."), { recursive: true });
      writeFileSync(f, t);
    };
    const reg = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: (m) => logs.push(m), writeDomainsYaml: (f, t) => (fail ? (() => { throw new Error("disk full"); })() : real(f, t)) });
    fail = true;
    await reg.create("domains", { name: "docs", label: "Docs" }); // resolves: pack.yaml committed
    expect(reg.list("domains")).toHaveLength(1);
    expect(Object.keys((await readPack(dir))!.workspaces!)).toEqual(["docs"]);
    expect(logs.some((l) => /regeneration failed.*disk full/.test(l))).toBe(true);
    expect(existsSync(domainsYamlFile(dir))).toBe(false);
    fail = false;
    await reg.create("domains", { name: "ops" });
    expect(Object.keys(readDomainRegistry(hubRoots(dir).kbBase))).toEqual(["docs", "ops"]);
  });

  // chmod is a no-op as root, so the test cannot fail the write there
  it.skipIf(process.getuid?.() === 0)("a failed pack.yaml write leaves memory unchanged", async () => {
    const dir = mkdir();
    const reg = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {} });
    await reg.create("domains", { name: "docs" });
    // a read-only pack folder makes the next write fail
    chmodSync(dirname(packFile(dir)), 0o500);
    try {
      await expect(reg.create("domains", { name: "ops" })).rejects.toThrow();
    } finally {
      chmodSync(dirname(packFile(dir)), 0o700);
    }
    expect(reg.list("domains")).toHaveLength(1);
  });

  it("reserved and malformed domain names are refused on create and in the seed", async () => {
    const dir = mkdir();
    const { call } = await start(dir);
    for (const n of ["_unclassified", "entries", "registry", "domains", "A", "-ab"]) {
      expect((await call("POST", "/v1/registry/domains", { name: n })).status).toBe(400);
    }
    const src = mkdir();
    const f = join(src, "domains.yaml");
    writeFileSync(f, stringify({ domains: { registry: { label: "R" } } }));
    await expect(createHubServer({ dataDir: mkdir(), registrySeed: { domainsYaml: f } })).rejects.toThrow(/reserved name/);
  });

  it("a seeded wolf subscribing to an unseeded domain fails startup naming wolf and domain, and releases the lock", async () => {
    const src = mkdir();
    const d = join(src, "domains.yaml");
    writeFileSync(d, stringify({ domains: { personal: { label: "P" } } }));
    const w = join(src, "w.yaml");
    writeFileSync(w, "name: gamma\ndomains: [personal, ghosts]\n");
    const dir = mkdir();
    await expect(createHubServer({ dataDir: dir, registrySeed: { domainsYaml: d, wolfYamls: [w] } })).rejects.toThrow(/"gamma".*"ghosts"/);
    await start(dir);
  });

  it("create wolf rejects a status field; a wolf with no work can be deleted", async () => {
    const dir = mkdir();
    seedFixture(dir);
    const roots = hubRoots(dir);
    const id = createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "t", assignee: "howler", successCriteria: "ok" } as never).id as string;
    stageWork(roots, id, "approved");
    const { call, place } = await start(dir);
    expect((await call("POST", "/v1/registry/wolves", { name: "w1", status: "retired" })).status).toBe(400);
    expect((await place("w1")).status).toBe(201);
    await call("POST", "/v1/registry/wolves/w1/retire");
    expect((await call("DELETE", "/v1/registry/wolves/w1")).status).toBe(200);
  });

  it("a retired wolf's claim is 403 forbidden; an unregistered wolf cannot claim through a worker token either", async () => {
    const dir = mkdir();
    seedFixture(dir);
    const roots = hubRoots(dir);
    const mk = () => {
      const id = createWork(roots, { kind: "task", domain: FIXTURE_DOMAIN, title: "t", assignee: "howler", successCriteria: "ok" } as never).id as string;
      stageWork(roots, id, "approved");
      return id;
    };
    const [a, b] = [mk(), mk()];
    const { call, place } = await start(dir);
    await place("wolf-a");
    await call("POST", "/v1/registry/wolves/wolf-a/retire");
    const res = await call("PUT", `/v1/work/${a}/hold`, undefined, as("wolf-a", "wolf"));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("forbidden");
    expect((await call("PUT", `/v1/work/${b}/hold`, undefined, as("unregistered", "wolf"))).status).toBe(403);
    expect((await call("PUT", `/v1/work/${b}/hold`, undefined, OP)).status).toBe(403); // the operator token claims as itself: not the assignee, so the reassign gate refuses
  });

  it("a hand-off failure on retire leaves the wolf active (the pack is the commit point), and a retry works", async () => {
    const dir = mkdir();
    let fail = true;
    const reg = createRegistry({ dataDir: dir, log: () => {}, handOff: async () => { if (fail) throw new Error("boom"); return { reassigned: ["x"], released: ["x"] }; } });
    await reg.create("wolves", { name: "w1" });
    await expect(reg.retire("w1")).rejects.toThrow(/not retired.*retrying retire is safe/);
    expect(reg.isRetired("w1")).toBe(false);
    fail = false;
    expect((await reg.retire("w1")).released).toEqual(["x"]);
  });
});

describe("registry over pack.yaml", () => {
  const OLD = {
    version: 1,
    hosts: [{ name: "h1" }],
    wolves: [{ name: "alpha", host: "h1", domains: ["acme"], tools: [], status: "active" }],
    domains: [{ name: "acme", label: "Acme", description: "Acme things", created: "2026-01-02" }],
    subscriptions: [{ wolf: "alpha", domain: "acme" }],
  };
  const withOldRegistry = () => {
    const dir = mkdir();
    mkdirSync(join(dir, "registry"), { recursive: true });
    writeFileSync(registryFile(dir), JSON.stringify(OLD, null, 2) + "\n");
    return dir;
  };

  it("imports registry.json once at start, then a domain add writes pack.yaml (revision bump, pack-only fields kept) and the generated domains.yaml, never registry.json", async () => {
    const dir = withOldRegistry();
    const before = readFileSync(registryFile(dir), "utf8");
    const reg = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {}, pack: { id: "demo", name: "Demo", owner: "owner" } });
    await reg.idle();
    const imported = (await readPack(dir))!;
    expect(imported.revision).toBe(1);
    expect(imported.pack).toEqual({ id: "demo", name: "Demo", owner: "owner" });
    expect(Object.keys(imported.workspaces!)).toEqual(["acme"]);
    expect(readDomainRegistry(hubRoots(dir).kbBase).acme?.label).toBe("Acme");
    expect(readFileSync(domainsYamlFile(dir), "utf8").startsWith("# generated from pack.yaml")).toBe(true);

    // a rerun does not overwrite: a pack-only edit survives the next start
    await writePack(dir, { ...imported, machines: { h1: { ...imported.machines.h1!, roles: ["worker", "gpu"] } } });
    const again = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {}, pack: { id: "other", name: "Other", owner: "x" } });
    await again.idle();
    expect((await readPack(dir))!.pack.id).toBe("demo");
    expect((await readPack(dir))!.revision).toBe(2);

    await again.create("domains", { name: "ranger", label: "Ranger" });
    const after = (await readPack(dir))!;
    expect(after.revision).toBe(3);
    expect(Object.keys(after.workspaces!)).toEqual(["acme", "ranger"]);
    expect(after.machines.h1!.roles).toEqual(["worker", "gpu"]);
    expect(Object.keys(readDomainRegistry(hubRoots(dir).kbBase))).toEqual(["acme", "ranger"]);
    expect(readFileSync(registryFile(dir), "utf8")).toBe(before);
  });

  it("a pack write landing between registry writes loses nothing; a deleted pack is a conflict, never a reset to revision 1; an invalid pack at runtime is engine_error", async () => {
    const dir = withOldRegistry();
    const reg = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {} });
    await reg.idle();
    await Promise.all([reg.create("domains", { name: "ranger" }), reg.create("domains", { name: "howler" })]);
    const mid = (await readPack(dir))!;
    await writePack(dir, { ...mid, machines: { ...mid.machines, extra: { roles: ["worker"], channel: "stable" } } }); // another writer
    await reg.create("domains", { name: "demo" });
    const after = (await readPack(dir))!;
    expect(Object.keys(after.workspaces!)).toEqual(["acme", "ranger", "howler", "demo"]);
    expect(Object.keys(after.machines)).toContain("extra");
    expect(after.revision).toBe(mid.revision + 2);

    writeFileSync(packFile(dir), "version: 1\nrevision: nope\n");
    await expect(reg.create("domains", { name: "alpha" })).rejects.toMatchObject({ code: "engine_error" });
    rmSync(packFile(dir));
    await expect(reg.create("domains", { name: "alpha" })).rejects.toMatchObject({ code: "conflict" });
    expect(existsSync(packFile(dir))).toBe(false);
  });

  it("a role is the grant: a librarian role survives a registry write, a workspace with role holders cannot be deleted, and dropping the grant drops the role", async () => {
    const dir = withOldRegistry();
    const reg = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {} });
    await reg.idle();
    await reg.create("domains", { name: "ranger" });
    await reg.create("wolves", { name: "howler", host: "h1" });
    await reg.mutatePack((p) => ({ next: { ...p, wolves: { ...p.wolves, alpha: { ...p.wolves.alpha!, roles: { acme: "contributor", ranger: "librarian" } }, howler: { ...p.wolves.howler!, roles: { ranger: "librarian" } } } }, out: undefined }));
    await reg.update("wolves", "alpha", { tools: ["coding"] });
    let now = (await readPack(dir))!;
    expect(now.wolves.alpha!.roles).toEqual({ acme: "contributor", ranger: "librarian" });
    expect(now.wolves.howler!.roles).toEqual({ ranger: "librarian" });
    await expect(reg.remove("domains", "ranger")).rejects.toThrow(/subscribers/);
    await reg.update("wolves", "alpha", { domains: ["acme"] });
    await reg.update("wolves", "howler", { domains: [] });
    await reg.remove("domains", "ranger");
    now = (await readPack(dir))!;
    expect(now.wolves.alpha!.roles).toEqual({ acme: "contributor" });
    expect(now.wolves.howler!.roles).toBeUndefined();
  });

  it("a wolf workspace survives a write and a restart through the wolf-cwd sidecar", async () => {
    const dir = mkdir();
    const src = mkdir();
    writeFileSync(join(src, "domains.yaml"), stringify({ domains: { acme: { label: "Acme" } } }));
    writeFileSync(join(src, "a.yaml"), "name: alpha\ndomains: [acme]\nworkspace: /work/alpha\n");
    const first = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {}, seed: { domainsYaml: join(src, "domains.yaml"), wolfYamls: [join(src, "a.yaml")] } });
    await first.idle();
    await first.create("domains", { name: "ranger" });
    const again = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: () => {} });
    await again.idle();
    expect(again.get("wolves", "alpha")).toMatchObject({ workspace: "/work/alpha" });
    expect(JSON.stringify(await readPack(dir))).not.toContain("/work/alpha");
  });

  it("an invalid pack.yaml at start does not crash: it is logged, registry.json is served, writes are refused, the generated yaml is left alone", async () => {
    const dir = withOldRegistry();
    mkdirSync(dirname(packFile(dir)), { recursive: true });
    writeFileSync(packFile(dir), "version: 1\nrevision: nope\n");
    mkdirSync(hubRoots(dir).kbBase, { recursive: true });
    writeFileSync(domainsYamlFile(dir), "domains:\n  keep: {}\n");
    const logs: string[] = [];
    const reg = createRegistry({ dataDir: dir, handOff: async () => ({ reassigned: [], released: [] }), log: (m) => logs.push(m) });
    await reg.idle();
    expect(logs.some((l) => /ERROR .*is invalid/.test(l))).toBe(true);
    expect(reg.list("domains")).toEqual([{ name: "acme", label: "Acme", description: "Acme things", created: "2026-01-02" }]);
    await expect(reg.create("domains", { name: "ranger" })).rejects.toThrow(/pack\.yaml is not usable/);
    expect(readFileSync(domainsYamlFile(dir), "utf8")).toBe("domains:\n  keep: {}\n");
  });
});
