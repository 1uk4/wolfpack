/** The hub curator: the KB sweep on the contributions lane, committed through commitKb, receipts relayed over the link. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { Engine } from "@wolfpack/engine";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { contentHash } from "@wolfpack/kb-store/shared";
import {
  readLedger,
  membershipOf,
  recordEntryMoves,
  leaseFile,
  writeSections,
  readSections,
  foldSections,
  ancestorJudgedFile,
} from "@wolfpack/kb-curate/librarian";
import { hostname } from "node:os";
import { utimesSync } from "node:fs";
import { createHubSweepWriter, SYSTEM_ACTOR } from "./curator.js";
import { createTokenStore } from "../auth/auth.js";
import { curatorFromEnv } from "../../cli/cli.js";
import { createHubServer, type HubServer, type HubOptions } from "../../server.js";
import { contributionsDir, contributionsRoot, hubRoots } from "../../ports/layout.js";
import { OP, seedTokens } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const w of sockets.splice(0)) w.terminate();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const engine = {
  call: async (step: string, schema: { parse: (v: unknown) => unknown }) => {
    if (step === "classifyToSection") return schema.parse({ section: "NEW", confidence: "low" });
    if (step === "matchSubject") return schema.parse({ match: "new", reason: "different" });
    return schema.parse({
      title: "Topic",
      kind: { type: "fact" },
      summary: "s",
      detail: "d",
      confidence: "high",
      facets: {},
      properties: {},
      proposedRelations: [],
    });
  },
  usage: { summarize: () => ({}) },
} as unknown as Engine;
const embedder = { embed: async () => [1, 0, 0], shouldCompact: () => false, compact: () => 0 } as any;
const curatorOpts = (extra: object = {}) => ({ enabled: true, pollMs: 0, createEngine: () => engine, getEmbedder: () => embedder, ...extra });

async function start(extra: Partial<HubOptions> = {}, dir = mkdtempSync(join(tmpdir(), "hubd-curator-"))) {
  if (!tmp.includes(dir)) tmp.push(dir);
  seedTokens(dir);
  const hub = await createHubServer({ dataDir: dir, port: 0, receiptPollMs: 40, ...extra });
  servers.push(hub);
  const pack = packSeeder(hub.url, OP);
  await pack.workspace("wp");
  await pack.machine("box");
  await pack.wolf("alpha", { host: "box", domains: ["wp"] });
  return { hub, dir };
}

const contribution = (n = 1) => ({
  from: "alpha",
  denTopicId: `topic-${n}`,
  change: "create",
  contentHash: contentHash(`# Title ${n}\n\nbody ${n}`),
  prevHash: null,
  domainHint: "wp",
  summary: "A summary",
  submitted: "2026-10-01 12:00",
  body: `# Title ${n}\n\nbody ${n}`,
  origin: "crawl",
  sourcePath: "/s",
});

class Conn {
  frames: LinkFrame[] = [];
  constructor(readonly ws: WebSocket) {
    sockets.push(ws);
    ws.on("message", (d) => {
      const p = parseLinkFrame(d.toString());
      if (p.ok) this.frames.push(p.frame);
    });
  }
  send(f: unknown) {
    this.ws.send(JSON.stringify(f));
  }
  frame<T extends LinkFrame["t"]>(t: T) {
    return this.frames.find((f) => f.t === t) as Extract<LinkFrame, { t: T }> | undefined;
  }
}
async function until(cond: () => unknown, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
async function connect(hub: HubServer, dir: string): Promise<Conn> {
  const store = createTokenStore(dir);
  const { token } = store.redeem(store.mintPairingCode({ kind: "worker", hostId: "box" }).code, "t", "worker", "box");
  const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: `Bearer ${token}` } });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  const c = new Conn(ws);
  c.send({ t: "hello", v: LINK_PROTOCOL_VERSION, hostId: "box", laptop: false, wolves: [{ name: "alpha", domains: ["wp"] }], kbRevisions: {} });
  await until(() => c.frame("welcome"), "welcome");
  return c;
}
/** Follow GET /v1/events; `text()` is everything received so far. */
function followEvents(hub: HubServer) {
  let buf = "";
  const ctl = new AbortController();
  void fetch(hub.url + "/v1/events", { headers: OP, signal: ctl.signal })
    .then(async (r) => {
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value);
      }
    })
    .catch(() => undefined);
  afterEachStops.push(() => ctl.abort());
  return { text: () => buf, types: () => [...buf.matchAll(/"type":"([a-z._]+)"/g)].map((m) => m[1]) };
}
const afterEachStops: Array<() => void> = [];
afterEach(() => afterEachStops.splice(0).forEach((f) => f()));

const lane = (dir: string) => contributionsDir(dir, "alpha");
const entryFiles = (dir: string) => {
  const d = join(dir, "kb", "base", "domains", "wp", "entries");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".md")) : [];
};

describe("hub curator", () => {
  it("a contribution pushed over the link becomes a committed entry, a receipt, and events", async () => {
    const { hub, dir } = await start({ curator: curatorOpts() });
    const events = followEvents(hub);
    await new Promise((r) => setTimeout(r, 100));
    const conn = await connect(hub, dir);
    conn.send({ t: "contribute", id: "c1", wolf: "alpha", contribution: contribution() });
    await until(() => conn.frame("contribute.ack"), "contribute.ack");
    expect(conn.frame("contribute.ack")).toMatchObject({ status: "accepted" });
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(1);

    const run = await hub.runCuratorOnce();
    expect(run).toMatchObject({ outcome: "ran", processed: 1, created: 1 });
    expect(run!.error).toBeUndefined();

    // the entry, through commitKb: file, digest, INDEX, exactly one entry_written
    const files = entryFiles(dir);
    expect(files).toHaveLength(1);
    const id = files[0].slice(0, -3);
    expect(id).toMatch(/^kb-wp-[0-9A-Za-z]{7}$/);
    const domainDir = join(dir, "kb", "base", "domains", "wp");
    expect(readFileSync(join(domainDir, "INDEX.md"), "utf8")).toContain(id);
    expect(readFileSync(join(domainDir, "_digest.json"), "utf8")).toContain(id);
    expect(readFileSync(join(domainDir, "_registry.md"), "utf8")).toContain(id);
    const written = readLedger(hub.roots).filter((e) => (e as { t: string }).t === "entry_written");
    expect(written).toHaveLength(1);
    // one decision event per contribution, next to the contribution event, carrying the routing; sweep_item carries the same summary
    const decisions = readLedger(hub.roots).filter((e) => (e as { t: string }).t === "decision");
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ outcome: "create", entryId: id, routing: { route: "new", target: id } });
    // the lane item moved, the receipt was written
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(0);
    expect(readdirSync(join(lane(dir), "_processed"))).toHaveLength(1);
    const receipts = readdirSync(join(dir, "kb", "ops", "receipts", "alpha"));
    expect(receipts).toHaveLength(1);
    expect(readFileSync(join(dir, "kb", "ops", "receipts", "alpha", receipts[0]), "utf8")).toContain(`outcome: create`);
    // the events
    await until(() => events.types().includes("sweep_finished"), "sweep_finished");
    const types = events.types();
    expect(types.filter((t) => t === "sweep_started")).toHaveLength(1);
    expect(types.filter((t) => t === "sweep_item")).toHaveLength(1);
    expect(types.filter((t) => t === "sweep_finished")).toHaveLength(1);
    expect(types).toContain("kb.changed");
    expect(events.text()).toContain(id);
    expect(events.text()).toContain('"decision":{"outcome":"create"');
    // sweep_item says where the entry landed (the live map and log group by it)
    expect(events.text()).toMatch(new RegExp(`"type":"sweep_item"[^\\n]*"domain":"wp"`));
    // the receipt is relayed back over the link
    await until(() => conn.frame("receipt"), "receipt frame");
    expect(conn.frame("receipt")).toMatchObject({ wolf: "alpha", content: expect.stringContaining("outcome: create") });
  }, 30_000);

  it("an idle lane does nothing", async () => {
    const { hub, dir } = await start({ curator: curatorOpts() });
    const events = followEvents(hub);
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "idle", processed: 0 });
    await new Promise((r) => setTimeout(r, 100));
    expect(events.types().filter((t) => t.startsWith("sweep_"))).toEqual([]);
    expect(entryFiles(dir)).toEqual([]);
  });

  it("is on by default, off when set to false; HUBD_CURATOR unset means on", async () => {
    const { hub, dir } = await start({ curator: { pollMs: 0, createEngine: () => engine, getEmbedder: () => embedder } });
    expect(JSON.parse(readFileSync(leaseFile(contributionsRoot(dir)), "utf8")).owner).toBe("hub");
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "idle" });
    const off = await start({ curator: { enabled: false } });
    expect(await off.hub.runCuratorOnce()).toBeUndefined();
    expect(existsSync(leaseFile(contributionsRoot(off.dir)))).toBe(false);
    expect(curatorFromEnv({}).enabled).toBeUndefined(); // unset: the hub decides (on, except library hubs)
    for (const v of ["0", "off", "false"]) expect(curatorFromEnv({ HUBD_CURATOR: v })).toEqual({ enabled: false });
    expect(curatorFromEnv({ HUBD_CURATOR: "1", HUBD_CURATOR_POLL_MS: "0" })).toMatchObject({ enabled: true, pollMs: 0 });
    expect(curatorFromEnv({ HUBD_CURATOR: "1" })).toMatchObject({ pollMs: 60000 });
  });

  it("auto rebuild preview is off and misfit re-placement is a dry run unless the env switches say otherwise", () => {
    expect(curatorFromEnv({ HUBD_CURATOR: "1" })).toMatchObject({ autoRebuildPreview: false, replaceDryRun: true });
    expect(curatorFromEnv({ HUBD_CURATOR: "1", WOLFPACK_KB_AUTO_REBUILD_PREVIEW: "1", WOLFPACK_KB_REPLACE_MISFITS: "1" })).toMatchObject({
      autoRebuildPreview: true,
      replaceDryRun: false,
    });
  });

  it("holds the hub lease while on and releases it on close", async () => {
    const { hub, dir } = await start({ curator: curatorOpts() });
    expect(JSON.parse(readFileSync(leaseFile(contributionsRoot(dir)), "utf8")).owner).toBe("hub");
    await hub.close();
    servers.pop();
    expect(existsSync(leaseFile(contributionsRoot(dir)))).toBe(false);
  });

  it("refuses to start while a fresh wolf lease exists, and with a foreign lane", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-curator-"));
    tmp.push(dir);
    seedTokens(dir);
    mkdirSync(join(dir, "kb", "ops", "inbox"), { recursive: true });
    writeFileSync(
      join(dir, "kb", "ops", "inbox", ".sweep-lease"),
      JSON.stringify({ owner: "wolf", pid: process.pid, host: require("node:os").hostname(), at: new Date().toISOString() }),
    );
    await expect(createHubServer({ dataDir: dir, port: 0, curator: curatorOpts() })).rejects.toThrow(/wolf-side sweep holds the sweep lease/);
    // the failed start released the KB writer lock: a plain hub starts on the same dir
    const ok = await createHubServer({ dataDir: dir, port: 0 });
    servers.push(ok);
    await ok.close();
    servers.pop();
    const dir2 = mkdtempSync(join(tmpdir(), "hubd-curator-"));
    tmp.push(dir2);
    seedTokens(dir2);
    await expect(createHubServer({ dataDir: dir2, port: 0, inboxRoot: join(dir2, "elsewhere"), curator: curatorOpts() })).rejects.toThrow(
      /own contributions lane/,
    );
    await expect(createHubServer({ dataDir: dir2, port: 0, receiptsRoot: join(dir2, "elsewhere"), curator: curatorOpts() })).rejects.toThrow(
      /own receipts lane/,
    );
  });

  it("a racing commit is a conflict: the item stays in the lane, no receipt, sweep_finished carries the error", async () => {
    let raced = false;
    const { hub, dir } = await start({
      curator: curatorOpts({
        afterEntryRead: (id: string) => {
          if (raced) return;
          raced = true;
          const d = join(dir, "kb", "base", "domains", "wp", "entries");
          mkdirSync(d, { recursive: true });
          writeFileSync(join(d, `${id}.md`), "a racing writer\n"); // appears after the compare-and-set was read
        },
      }),
    });
    const events = followEvents(hub);
    await new Promise((r) => setTimeout(r, 100));
    mkdirSync(lane(dir), { recursive: true });
    const c = contribution(2);
    writeFileSync(
      join(lane(dir), "topic-2-aaaaaaaaaa.md"),
      `---\nfrom: alpha\nden_topic_id: ${c.denTopicId}\ncontent_hash: ${c.contentHash}\nprev_hash: null\ndomain_hint: wp\n---\n\n${c.body}\n`,
    );
    const run = await hub.runCuratorOnce();
    expect(run!.error).toMatch(/stale write|conflict/);
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(1);
    expect(existsSync(join(lane(dir), "_processed"))).toBe(false);
    expect(existsSync(join(dir, "kb", "ops", "receipts", "alpha"))).toBe(false);
    await until(() => events.types().includes("sweep_finished"), "sweep_finished");
    expect(events.types().filter((t) => t === "sweep_started")).toHaveLength(1);
    expect(events.text()).toMatch(/"type":"sweep_finished"[^\n]*"error":"[^"]*(stale write|conflict)/);
    expect(readLedger(hub.roots).filter((e) => (e as { t: string }).t === "entry_written")).toHaveLength(0);
  }, 30_000);
});

const drop = (dir: string, n: number) => {
  mkdirSync(lane(dir), { recursive: true });
  const c = contribution(n);
  writeFileSync(
    join(lane(dir), `topic-${n}-aaaaaaaaa${n}.md`),
    `---\nfrom: alpha\nden_topic_id: ${c.denTopicId}\ncontent_hash: ${c.contentHash}\nprev_hash: null\ndomain_hint: wp\n---\n\n${c.body}\n`,
  );
};
const ledgerCount = (hub: HubServer, t: string) => readLedger(hub.roots).filter((e) => (e as { t: string }).t === t).length;
const wolfLease = (dir: string, o: object = {}) => {
  mkdirSync(join(dir, "kb", "ops", "inbox"), { recursive: true });
  writeFileSync(
    join(dir, "kb", "ops", "inbox", ".sweep-lease"),
    JSON.stringify({ owner: "wolf", pid: process.pid, host: hostname(), at: new Date().toISOString(), ...o }),
  );
};
const freshDir = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-curator-"));
  tmp.push(d);
  seedTokens(d);
  return d;
};

describe("hub curator: default-on exceptions, preflight and the settings", () => {
  it("an implicit default stays off on a library hub (custom lanes) and never refuses to start; an explicit true still refuses", async () => {
    const dir = freshDir();
    const a = await createHubServer({ dataDir: dir, port: 0, inboxRoot: join(dir, "elsewhere"), curator: { pollMs: 0 } });
    servers.push(a);
    expect(await a.runCuratorOnce()).toBeUndefined();
    const dir2 = freshDir();
    const b = await createHubServer({ dataDir: dir2, port: 0, receiptsRoot: join(dir2, "elsewhere"), curator: { pollMs: 0 } });
    servers.push(b);
    expect(await b.runCuratorOnce()).toBeUndefined();
    const dir3 = freshDir();
    await expect(createHubServer({ dataDir: dir3, port: 0, inboxRoot: join(dir3, "elsewhere"), curator: curatorOpts() })).rejects.toThrow(
      /own contributions lane/,
    );
  });

  it("an implicit default starts on a fresh wolf lease and skips ticks while it lasts; the choice is not frozen at startup", async () => {
    const dir = freshDir();
    wolfLease(dir);
    const hub = await createHubServer({ dataDir: dir, port: 0, curator: { pollMs: 0, createEngine: () => engine, getEmbedder: () => embedder } });
    servers.push(hub);
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "skipped", error: "a wolf-side sweep holds the sweep lease" });
    rmSync(join(dir, "kb", "ops", "inbox", ".sweep-lease"));
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "idle" });
  });

  it("preflight: an unusable embedder skips the tick with one warning, however often it ticks", async () => {
    const prevProvider = process.env.WOLFPACK_EMBED_PROVIDER;
    const prevDir = process.env.WOLFPACK_EMBED_MODEL_DIR;
    process.env.WOLFPACK_EMBED_PROVIDER = "onnx";
    delete process.env.WOLFPACK_EMBED_MODEL_DIR;
    const warns: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void warns.push(a.join(" "));
    try {
      const { hub } = await start({ curator: { pollMs: 0, createEngine: () => engine } });
      const first = await hub.runCuratorOnce();
      expect(first).toMatchObject({ outcome: "skipped" });
      expect(first!.error).toContain("WOLFPACK_EMBED_MODEL_DIR");
      await hub.runCuratorOnce();
      expect(warns.filter((w) => w.includes("[curator] skipped"))).toHaveLength(1);
    } finally {
      console.warn = warn;
      if (prevProvider === undefined) delete process.env.WOLFPACK_EMBED_PROVIDER;
      else process.env.WOLFPACK_EMBED_PROVIDER = prevProvider;
      if (prevDir !== undefined) process.env.WOLFPACK_EMBED_MODEL_DIR = prevDir;
    }
  });

  it("the running curator picks up a changed merge.high: a 0.95 match merges with no subject check at the default 0.90, and asks the model once high is 0.99", async () => {
    const run = async (high?: number) => {
      const calls: string[] = [];
      const counting = {
        call: (step: string, ...rest: unknown[]) => {
          calls.push(step);
          return (engine as any).call(step, ...rest);
        },
        usage: (engine as any).usage,
      } as unknown as Engine;
      // the first entry embeds to [1,0,0]; contribution 2 scores 0.95 against it
      const emb = {
        embed: async (t: string) => (t.includes("Title 2") ? [0.95, Math.sqrt(1 - 0.95 * 0.95), 0] : [1, 0, 0]),
        shouldCompact: () => false,
        compact: () => 0,
      } as any;
      const { hub, dir } = await start({ curator: { pollMs: 0, createEngine: () => counting, getEmbedder: () => emb } });
      drop(dir, 1);
      await hub.runCuratorOnce();
      if (high !== undefined) {
        const s = createTokenStore(dir);
        const r = s.redeem(s.mintPairingCode({ kind: "console" }).code, "boss", "console");
        s.setOwner(r.tokenId, true);
        const p = await fetch(hub.url + "/v1/kb/settings", {
          method: "PATCH",
          headers: { Authorization: `Bearer ${r.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ merge: { high } }),
        });
        expect(p.status).toBe(200);
      }
      calls.length = 0;
      drop(dir, 2);
      await hub.runCuratorOnce();
      return calls.filter((c) => c === "matchSubject").length;
    };
    expect(await run()).toBe(0);
    expect(await run(0.99)).toBeGreaterThan(0);
  });
});

describe("hub curator: wolf lease refusals", () => {
  it("refuses a live-pid wolf lease (own pid and another live pid), accepts a stale one and a dead-pid one", async () => {
    const dir = freshDir();
    wolfLease(dir, { pid: process.ppid }); // another live process on this host
    await expect(createHubServer({ dataDir: dir, port: 0, curator: curatorOpts() })).rejects.toThrow(/wolf-side sweep holds the sweep lease/);
    wolfLease(dir, { pid: process.pid });
    await expect(createHubServer({ dataDir: dir, port: 0, curator: curatorOpts() })).rejects.toThrow(/wolf-side sweep holds the sweep lease/);
    // a lease from another host cannot be pid-checked: held until it is stale by age
    wolfLease(dir, { pid: 1, host: "elsewhere" });
    await expect(createHubServer({ dataDir: dir, port: 0, curator: curatorOpts() })).rejects.toThrow(/wolf-side sweep holds the sweep lease/);
    const f = join(dir, "kb", "ops", "inbox", ".sweep-lease");
    const old = new Date(Date.now() - 3 * 3600_000);
    utimesSync(f, old, old); // stale by age
    const a = await createHubServer({ dataDir: dir, port: 0, curator: curatorOpts() });
    servers.push(a);
    await a.close();
    servers.pop();
    wolfLease(dir, { pid: 2147483000 }); // dead pid on this host: stale at once
    const b = await createHubServer({ dataDir: dir, port: 0, curator: curatorOpts() });
    servers.push(b);
  }, 30_000);

  it("a wolf lease that appears while the hub runs skips the tick", async () => {
    const { hub, dir } = await start({ curator: curatorOpts() });
    drop(dir, 1);
    wolfLease(dir);
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "skipped" });
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(1);
  });
});

describe("hub curator: failures", () => {
  const pairs = (events: ReturnType<typeof followEvents>) => ({
    s: events.types().filter((t) => t === "sweep_started").length,
    f: events.types().filter((t) => t === "sweep_finished").length,
  });

  it("a writeReceipt failure after the commit: the entry stays, the item stays queued, started/finished are paired", async () => {
    const { hub, dir } = await start({
      curator: curatorOpts({
        wrapWriter: (w: any) => ({
          ...w,
          writeReceipt: () => {
            throw new Error("disk full");
          },
        }),
      }),
    });
    const events = followEvents(hub);
    await new Promise((r) => setTimeout(r, 100));
    drop(dir, 1);
    const run = await hub.runCuratorOnce();
    expect(run!.error).toMatch(/disk full/);
    expect(entryFiles(dir)).toHaveLength(1);
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(1);
    await until(() => events.types().includes("sweep_finished"), "sweep_finished");
    expect(pairs(events)).toEqual({ s: 1, f: 1 });
  }, 30_000);

  it("a markProcessed failure after the commit and the receipt: same", async () => {
    const { hub, dir } = await start({
      curator: curatorOpts({
        wrapWriter: (w: any) => ({
          ...w,
          markProcessed: () => {
            throw new Error("EROFS");
          },
        }),
      }),
    });
    const events = followEvents(hub);
    await new Promise((r) => setTimeout(r, 100));
    drop(dir, 1);
    const run = await hub.runCuratorOnce();
    expect(run!.error).toMatch(/EROFS/);
    expect(entryFiles(dir)).toHaveLength(1);
    expect(readdirSync(join(dir, "kb", "ops", "receipts", "alpha"))).toHaveLength(1);
    await until(() => events.types().includes("sweep_finished"), "sweep_finished");
    expect(pairs(events)).toEqual({ s: 1, f: 1 });
  }, 30_000);

  it("a throw mid-tick (outside any item) still pairs sweep_started with sweep_finished", async () => {
    const { hub, dir } = await start({
      curator: curatorOpts({
        wrapWriter: (w: any) => ({
          ...w,
          renderDomain: () => {
            throw new Error("render blew up");
          },
        }),
      }),
    });
    const events = followEvents(hub);
    await new Promise((r) => setTimeout(r, 100));
    drop(dir, 1);
    await hub.runCuratorOnce();
    await new Promise((r) => setTimeout(r, 200));
    expect(pairs(events)).toEqual({ s: 1, f: 1 });
    // the curator keeps working afterwards
    await expect(hub.runCuratorOnce()).resolves.toBeDefined();
  }, 30_000);

  // A parent section (with a child) holding 11 direct entries: over the split threshold, so the sweep reports it.
  const seedOversize = (dir: string) => {
    const sec = (id: string, parent: string | null, childIds: string[]) => ({
      id,
      domain: "wp",
      parent,
      depth: parent ? 1 : 0,
      label: id,
      title: id,
      centroid: [1, 0, 0],
      memberCount: 11,
      childIds,
      summary: "s",
      summaryHash: "h",
      dirty: false,
      memberCountAtLastLabel: 11,
      created: "2026-10-01",
      updated: "2026-10-01",
    });
    writeSections(hubRoots(dir), [sec("sec-wp-aaaaaa", null, ["sec-wp-bbbbbb"]), sec("sec-wp-bbbbbb", "sec-wp-aaaaaa", [])] as never);
    const eDir = join(dir, "kb", "base", "domains", "wp", "entries");
    mkdirSync(eDir, { recursive: true });
    // splitThresholdFor(13 entries) = 12: 13 direct entries under sec-wp-aaaaaa is over the domain-scaled threshold
    for (let i = 0; i < 13; i++)
      writeFileSync(
        join(eDir, `kb-wp-seed${String(i).padStart(3, "0")}.md`),
        `---\nid: kb-wp-seed${String(i).padStart(3, "0")}\ndomain: wp\nsection: sec-wp-aaaaaa\n---\nseed\n`,
      );
  };

  it("onSplitDue is NOT fired when the tick throws mid-sweep", async () => {
    const calls: string[] = [];
    const { hub, dir } = await start({
      curator: curatorOpts({
        onSplitDue: (d: string) => void calls.push(d),
        wrapWriter: (w: any) => ({
          ...w,
          renderDomain: () => {
            throw new Error("render blew up");
          },
          appendLedger: () => {
            throw new Error("ledger blew up");
          },
        }),
      }),
    });
    seedOversize(dir);
    drop(dir, 1);
    await hub.runCuratorOnce();
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toEqual([]);
  }, 30_000);

  it("fires onSplitDue once, after the split judgement of an oversize section has failed three ticks in a row (the hook path works)", async () => {
    // The sweep splits an oversize section itself; "a rebuild is due" is only the fallback for one it cannot settle. The verdict write
    // (the only writeSections that carries keptDirectCount) throws, so each tick counts one failure for the section.
    const calls: string[] = [];
    const wrapWriter = (w: any) => ({
      ...w,
      writeDomainSections: (r: any, d: string, s: any[], o: any) => {
        if (s.some((x) => x.keptDirectCount !== undefined)) throw new Error("disk full");
        return w.writeDomainSections(r, d, s, o);
      },
    });
    const { hub, dir } = await start({ curator: curatorOpts({ onSplitDue: (d: string) => void calls.push(d), wrapWriter }) });
    seedOversize(dir);
    for (let i = 1; i <= 2; i++) {
      drop(dir, i);
      await hub.runCuratorOnce();
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toEqual([]);
    drop(dir, 3);
    await hub.runCuratorOnce();
    await until(() => calls.length > 0, "onSplitDue fired");
    drop(dir, 4);
    await hub.runCuratorOnce();
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toEqual(["wp"]);
  }, 60_000);

  it("with autoRebuildPreview off no requester call happens even when a section is oversize", async () => {
    // The server attaches the requester hook only when autoRebuildPreview is true: with it off the curator has no hook to call.
    // The requester stamps rebuild-requests.json the moment it previews, so its absence shows no requester call happened.
    const { hub, dir } = await start({ curator: curatorOpts({ autoRebuildPreview: false }) });
    seedOversize(dir);
    drop(dir, 1);
    await hub.runCuratorOnce();
    await new Promise((r) => setTimeout(r, 100));
    expect(readLedger(hub.roots).length).toBeGreaterThan(0); // the sweep ran
    expect(existsSync(join(dir, "ledger", "rebuild-requests.json"))).toBe(false);
  }, 30_000);

  it("engine.call and embed run WITHOUT the KB writer queue held (a commit from inside them completes)", async () => {
    let inCall = 0;
    let inEmbed = 0;
    let hubRef: HubServer | undefined;
    const probe = async (n: number) => {
      const content = `---\nid: kb-wp-probe0${n}\n---\nprobe`;
      const r = await Promise.race([
        hubRef!
          .commitKb(
            { id: "operator", kind: "operator" } as any,
            {
              changes: [{ op: "create", domain: "wp", path: `entries/kb-wp-probe0${n}.md`, content, contentHash: contentHash(content), prevHash: null }],
            } as any,
          )
          .then(
            () => "done",
            () => "done",
          ),
        new Promise((res) => setTimeout(() => res("held"), 1500)),
      ]);
      return r;
    };
    const results: unknown[] = [];
    const slowEngine = {
      ...engine,
      call: async (...a: [string, any]) => {
        if (inCall++ === 0) results.push(await probe(1));
        return (engine as any).call(...a);
      },
    };
    const slowEmbedder = {
      ...embedder,
      embed: async () => {
        if (inEmbed++ === 0) results.push(await probe(2));
        return [1, 0, 0];
      },
    };
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => slowEngine, getEmbedder: () => slowEmbedder }) });
    hubRef = hub;
    drop(dir, 1);
    await hub.runCuratorOnce();
    expect(inCall).toBeGreaterThan(0);
    expect(results).toEqual(["done", "done"]);
  }, 30_000);

  it("pause waits for the tick in flight and blocks new ticks until resumed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inCall = new Promise<void>((r) => (entered = r));
    const gated = {
      ...engine,
      call: async (...a: [string, any]) => {
        entered();
        await gate;
        return (engine as any).call(...a);
      },
    };
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => gated }) });
    drop(dir, 1);
    const tick = hub.runCuratorOnce();
    await inCall;
    let paused = false;
    const pausing = hub.pauseCurator().then((resume) => {
      paused = true;
      return resume;
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(paused).toBe(false); // the tick is still in flight
    release();
    const resume = await pausing;
    expect((await tick)!.outcome).toBe("ran"); // the tick in flight was allowed to finish
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "skipped" });
    expect(existsSync(leaseFile(contributionsRoot(dir)))).toBe(true); // the lease is kept while paused
    resume();
    expect((await hub.runCuratorOnce())!.outcome).not.toBe("skipped");
  }, 30_000);

  it("pause is refused (busy) when the tick in flight outlives the bounded wait, and ticks resume afterwards", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inCall = new Promise<void>((r) => (entered = r));
    const gated = {
      ...engine,
      call: async (...a: [string, any]) => {
        entered();
        await gate;
        return (engine as any).call(...a);
      },
    };
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => gated, closeWaitMs: 50 }) });
    drop(dir, 1);
    const tick = hub.runCuratorOnce();
    await inCall;
    await expect(hub.pauseCurator()).rejects.toMatchObject({ code: "busy" });
    release();
    await tick;
    drop(dir, 1);
    expect((await hub.runCuratorOnce())!.outcome).not.toBe("skipped"); // the refused pause left no pause count behind
  }, 30_000);

  it("an over-budget sweep keeps the tick in flight until it really ends: no second sweep starts, pause is refused, then ticks resume", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inCall = new Promise<void>((r) => (entered = r));
    let calls = 0;
    const gated = {
      ...engine,
      call: async (...a: [string, any]) => {
        calls++;
        entered();
        await gate;
        return (engine as any).call(...a);
      },
    };
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => gated, closeWaitMs: 50, outerBudgetMs: 60 }) });
    drop(dir, 1);
    const tick = hub.runCuratorOnce();
    await inCall;
    await new Promise((r) => setTimeout(r, 200)); // past the outer budget; the sweep is aborted but still alive
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "busy", error: /still running/ }); // no second sweep while the first is alive; told apart from off/closing (undefined)
    await expect(hub.pauseCurator()).rejects.toMatchObject({ code: "busy" });
    expect(existsSync(leaseFile(contributionsRoot(dir)))).toBe(true);
    release();
    expect((await tick)!.error).toMatch(/time budget/);
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(1); // the item stays queued
    const resume = await hub.pauseCurator(); // the sweep has really ended: pause now resolves
    resume();
  }, 30_000);

  it("a sweep that never ends after its abort: the hard cap releases the tick, the status marks it stuck until the sweep ends", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inCall = new Promise<void>((r) => (entered = r));
    let calls = 0;
    const gated = {
      ...engine,
      call: async (...a: [string, any]) => {
        calls++;
        entered();
        await gate;
        return (engine as any).call(...a);
      },
    };
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => gated, outerBudgetMs: 60, abortGraceMs: 30, abortCapMs: 100 }) });
    drop(dir, 1);
    const activity = async () => (await (await fetch(hub.url + "/v1/kb/activity", { headers: OP })).json()) as { sweep?: { stuckSince?: string } };
    const tick = hub.runCuratorOnce();
    await inCall;
    expect((await tick)!.error).toMatch(/no longer waiting/); // released although the sweep is alive
    expect((await activity()).sweep?.stuckSince).toMatch(/^\d{4}-/);
    // inflight is free but the sweep is alive: the next tick reports it instead of "ran" with an empty result, and starts nothing
    const callsBefore = calls;
    drop(dir, 1);
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "busy", error: /stuck since \d{4}-/ });
    expect(calls).toBe(callsBefore);
    await expect(hub.pauseCurator()).rejects.toMatchObject({ code: "busy", message: /stuck/ }); // no resume function while the old sweep is alive
    release();
    await new Promise((r) => setTimeout(r, 100));
    (await hub.pauseCurator())(); // the sweep settled: pause works again
    expect((await activity()).sweep?.stuckSince).toBeUndefined(); // the sweep ended: marker cleared
  }, 30_000);

  it("a pause that began before the hard cap fired is refused (busy, stuck) when the cap lands during its wait", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inCall = new Promise<void>((r) => (entered = r));
    const gated = {
      ...engine,
      call: async (...a: [string, any]) => {
        entered();
        await gate;
        return (engine as any).call(...a);
      },
    };
    const { hub, dir } = await start({
      curator: curatorOpts({ createEngine: () => gated, outerBudgetMs: 60, abortGraceMs: 30, abortCapMs: 100, closeWaitMs: 5000 }),
    });
    drop(dir, 1);
    const tick = hub.runCuratorOnce();
    await inCall;
    // the pause starts while the tick is in flight; the cap releases the tick (the sweep stays alive) inside the pause's wait
    await expect(hub.pauseCurator()).rejects.toMatchObject({ code: "busy", message: /stuck/ });
    await tick;
    release();
    await new Promise((r) => setTimeout(r, 100));
    expect(await hub.runCuratorOnce()).not.toMatchObject({ outcome: "skipped" }); // the refused pause left no pause count behind
  }, 30_000);

  it("close() while a tick is in flight: nothing is written after the close, the lease stays until the tick ends, then goes", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inCall = new Promise<void>((r) => (entered = r));
    const gated = {
      ...engine,
      call: async (...a: [string, any]) => {
        entered();
        await gate;
        return (engine as any).call(...a);
      },
    };
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => gated, closeWaitMs: 50 }) });
    drop(dir, 1);
    const tick = hub.runCuratorOnce();
    await inCall;
    await hub.close();
    servers.pop();
    // closed, tick still running: the lease is still held
    expect(existsSync(leaseFile(contributionsRoot(dir)))).toBe(true);
    release();
    await tick;
    await until(() => !existsSync(leaseFile(contributionsRoot(dir))), "lease released after the tick ended");
    // nothing was written once the hub was closing
    expect(existsSync(join(dir, "kb", "ops", "receipts", "alpha"))).toBe(false);
    expect(existsSync(join(lane(dir), "_processed"))).toBe(false);
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(1);
  }, 30_000);

  it("close() landing between commitEntry and appendLedger lets the item finish: one entry, one entry_written, a receipt, the _processed move, then the lease goes", async () => {
    let reached!: () => void;
    const atLedger = new Promise<void>((r) => (reached = r));
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let first = true;
    const { hub, dir } = await start({
      curator: curatorOpts({
        wrapWriter: (w: any) => ({
          ...w,
          appendLedger: async (...a: unknown[]) => {
            if (first) {
              first = false;
              reached();
              await gate;
            }
            return w.appendLedger(...a);
          },
        }),
      }),
    });
    drop(dir, 1);
    const tick = hub.runCuratorOnce();
    await atLedger; // the entry is committed, the contribution is not yet marked seen
    expect(entryFiles(dir)).toHaveLength(1);
    const closing = hub.close();
    servers.pop();
    await new Promise((r) => setTimeout(r, 100));
    go();
    const run = await tick;
    await closing;
    expect(run!.error).toBeUndefined();
    expect(run).toMatchObject({ processed: 1, created: 1 });
    expect(entryFiles(dir)).toHaveLength(1);
    const ledger = readLedger(hub.roots) as Array<{ t: string }>;
    expect(ledger.filter((e) => e.t === "entry_written")).toHaveLength(1);
    expect(ledger.filter((e) => e.t === "contribution")).toHaveLength(1); // seen: a restart does not create it again
    expect(readdirSync(join(dir, "kb", "ops", "receipts", "alpha"))).toHaveLength(1);
    expect(readdirSync(join(lane(dir), "_processed"))).toHaveLength(1);
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(0);
    await until(() => !existsSync(leaseFile(contributionsRoot(dir))), "lease released");
  }, 30_000);

  it("unchanged path: close() after the ledger append (contribution seen, nothing committed) still gets the receipt and the _processed move", async () => {
    let reached!: () => void;
    const atLedger = new Promise<void>((r) => (reached = r));
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let armed = false;
    const { hub, dir } = await start({
      curator: curatorOpts({
        wrapWriter: (w: any) => ({
          ...w,
          appendLedger: async (...a: unknown[]) => {
            const r = await w.appendLedger(...a);
            if (armed) {
              armed = false;
              reached();
              await gate;
            }
            return r;
          },
        }),
      }),
    });
    // An anchored verbatim contribution, sent twice with identical text and source (only the hash differs): the second one is
    // "unchanged": nothing to commit, but its ledger append still marks the contribution seen.
    const anchored = (n: number) => {
      mkdirSync(lane(dir), { recursive: true });
      writeFileSync(
        join(lane(dir), `rule-${n}-aaaaaaaaaa.md`),
        `---\nfrom: alpha\nden_topic_id: work-wp-FEAT001\ncontent_hash: sha256:c0de${n}\nprev_hash: null\ndomain_hint: wp\nanchor: work-wp-FEAT001\nverbatim: true\n---\n\n# A rule\n\nsame body\n`,
      );
    };
    anchored(1);
    await hub.runCuratorOnce(); // creates the entry
    anchored(2);
    const writtenBefore = ledgerCount(hub, "entry_written");
    armed = true;
    const tick = hub.runCuratorOnce();
    await atLedger;
    expect(ledgerCount(hub, "entry_written")).toBe(writtenBefore); // nothing was committed for this item
    const closing = hub.close();
    servers.pop();
    await new Promise((r) => setTimeout(r, 100));
    go();
    const run = await tick;
    await closing;
    expect(run!.error).toBeUndefined();
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(0);
    expect(readdirSync(join(lane(dir), "_processed"))).toHaveLength(2);
    expect(readdirSync(join(dir, "kb", "ops", "receipts", "alpha"))).toHaveLength(2); // the unchanged item has its receipt
    expect(entryFiles(dir)).toHaveLength(1);
  }, 30_000);

  it("no lease leaks when start() or a later startup step throws", async () => {
    const dir = freshDir();
    await expect(
      createHubServer({
        dataDir: dir,
        port: 0,
        curator: curatorOpts({
          pollMs: 1000,
          afterStart: () => {
            throw new Error("startup step failed");
          },
        }),
      }),
    ).rejects.toThrow(/startup step failed/);
    expect(existsSync(leaseFile(contributionsRoot(dir)))).toBe(false);
    const again = await createHubServer({ dataDir: dir, port: 0, curator: curatorOpts() }); // and a retry can take it
    servers.push(again);
  }, 30_000);
});

describe("hub curator: entry_written dedupe is per commit", () => {
  const roots = () => {
    const b = mkdtempSync(join(tmpdir(), "hubd-dedupe-"));
    tmp.push(b);
    return { kbBase: join(b, "base"), opsRoot: join(b, "ops"), denLocal: join(b, "den") } as any;
  };
  const ew = (id: string) => ({ id: "x", at: "t", t: "entry_written", entryId: id, canonicalId: id, action: "create" }) as any;

  it("drops one sweep entry_written per committed entry, keeps the others, and a patch adds none", async () => {
    const r = roots();
    const commits: unknown[] = [];
    const w = createHubSweepWriter({ commit: async (_a: any, req: any) => (commits.push(req), {} as any), exclusive: async (fn: any) => fn() });
    // two commits of the same id in one tick (create, then a merge rewrite): two pending
    w.pending.set("kb-wp-aaaaaaa", 2);
    await w.appendLedger(r, [ew("kb-wp-aaaaaaa"), ew("kb-wp-bbbbbbb")]);
    expect(w.pending.get("kb-wp-aaaaaaa")).toBe(1); // one consumed, one still owed
    expect(readLedger(r).map((e: any) => e.entryId)).toEqual(["kb-wp-bbbbbbb"]); // only the id nobody committed through commitKb
    await w.appendLedger(r, [ew("kb-wp-aaaaaaa")]);
    expect(w.pending.size).toBe(0);
    // a patch of an existing entry goes through commit but owes no drop: its sweep-made entry_written (none) is never swallowed
    await w.patchEntry(r, "wp", "kb-wp-ccccccc", "patched");
    expect(w.pending.size).toBe(0);
    await w.appendLedger(r, [ew("kb-wp-ccccccc")]);
    expect(readLedger(r).map((e: any) => e.entryId)).toEqual(["kb-wp-bbbbbbb", "kb-wp-ccccccc"]);
    expect(SYSTEM_ACTOR.kind).toBe("system");
  });

  it("a decision event is not an entry_written: it passes through, consumes no owed drop, and does not open the close gate's committed flag", async () => {
    const r = roots();
    let closing = false;
    const w = createHubSweepWriter({ commit: async () => ({}) as any, exclusive: async (fn: any) => fn(), closing: () => closing });
    w.pending.set("kb-wp-aaaaaaa", 1);
    const dec = { id: "d", at: "t", t: "decision", from: "alpha", denTopicId: "x", hash: "h", outcome: "reject", reason: "r" } as any;
    await w.appendLedger(r, [dec]);
    expect(w.pending.get("kb-wp-aaaaaaa")).toBe(1);
    expect(readLedger(r).map((e: any) => e.t)).toEqual(["decision"]);
    // closing: the reject path's decision append (after its receipt and move) is allowed, but a decision alone does not mark the item
    // committed, so a later write that opens a new item is still refused.
    closing = true;
    await w.appendLedger(r, [{ ...dec, id: "d2" }]);
    await expect(w.writeReceipt(r, "alpha", {} as any, "reject", "x")).rejects.toThrow(/shutting down/);
  });

  it("a maintenance patch (the section-line strip) does not open the close gate for the rest of the tick", async () => {
    const r = roots();
    let closing = false;
    const w = createHubSweepWriter({ commit: async () => ({}) as any, exclusive: async (fn: any) => fn(), closing: () => closing });
    await (w.patchMaintenance ?? w.patchEntry)(r, "wp", "e-1", "text"); // what sweep.ts hands the strip
    closing = true;
    await expect(w.patchEntry(r, "wp", "e-2", "text")).rejects.toThrow(/shutting down/);
    await expect(w.writeReceipt(r, "alpha", {} as any, "reject", "x")).rejects.toThrow(/shutting down/);
  });

  it("a failed ledger append consumes nothing (the owed drops survive a retry)", async () => {
    const r = roots();
    const w = createHubSweepWriter({
      commit: async () => ({}) as any,
      exclusive: async () => {
        throw new Error("append failed");
      },
    });
    w.pending.set("kb-wp-aaaaaaa", 1);
    await expect(w.appendLedger(r, [ew("kb-wp-aaaaaaa"), ew("kb-wp-bbbbbbb")])).rejects.toThrow(/append failed/);
    expect(w.pending.get("kb-wp-aaaaaaa")).toBe(1);
  });
});

describe("hub curator: commit intent closes the commit→append window", () => {
  it("appendLedger failing after commitEntry leaves a live entry with the contribution unseen; the outcome of the next tick is pinned here", async () => {
    let failed = false;
    const { hub, dir } = await start({
      curator: curatorOpts({
        wrapWriter: (w: any) => ({
          ...w,
          appendLedger: async (...a: unknown[]) => {
            if (!failed) {
              failed = true;
              throw new Error("ledger down");
            }
            return w.appendLedger(...a);
          },
        }),
      }),
    });
    drop(dir, 1);
    const first = await hub.runCuratorOnce();
    expect(first!.error).toMatch(/ledger down/);
    expect(entryFiles(dir)).toHaveLength(1);
    expect(ledgerCount(hub, "entry_written")).toBe(1); // commitKb logged it
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(1); // still queued, hash not marked seen
    // sweep.ts keeps the unwritten batch and appends it again in its final ledger write, so a FAILING (not crashing) append is
    // repaired in the same tick: the contribution is seen by the next tick, which retires it as a duplicate. Still one entry,
    // one entry_written, no second create; the contributor gets no receipt for it (it was never answered).
    expect(ledgerCount(hub, "contribution")).toBe(1);
    await hub.runCuratorOnce();
    expect(entryFiles(dir)).toHaveLength(1);
    expect(ledgerCount(hub, "entry_written")).toBe(1);
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(0);
    expect(existsSync(join(dir, "kb", "ops", "receipts", "alpha"))).toBe(false);
  }, 30_000);

  it("a restart between commitEntry and appendLedger: the intent is replayed, no second entry, one entry_written, the item is retired", async () => {
    const { hub, dir } = await start({
      curator: curatorOpts({
        wrapWriter: (w: any) => ({
          ...w,
          appendLedger: async () => {
            throw new Error("process died");
          },
        }),
      }),
    });
    drop(dir, 1);
    const first = await hub.runCuratorOnce();
    expect(first!.error).toBeDefined();
    expect(entryFiles(dir)).toHaveLength(1);
    expect(ledgerCount(hub, "contribution")).toBe(0); // unseen: exactly the window
    expect(existsSync(join(dir, "kb", "ops", "pending-commit.json"))).toBe(true);
    await hub.close();
    servers.pop();
    const { hub: hub2 } = await start({ curator: curatorOpts() }, dir); // restart on the same data dir
    await hub2.runCuratorOnce();
    await hub2.runCuratorOnce();
    expect(entryFiles(dir)).toHaveLength(1);
    expect(ledgerCount(hub2, "contribution")).toBe(1);
    expect(ledgerCount(hub2, "entry_written")).toBe(1); // commitKb's, not doubled by the replay
    expect(ledgerCount(hub2, "decision")).toBe(1);
    expect(readdirSync(lane(dir)).filter((f) => f.endsWith(".md"))).toHaveLength(0);
    expect(existsSync(join(dir, "kb", "ops", "pending-commit.json"))).toBe(false);
  }, 30_000);
});

describe("hub curator: ancestor repair", () => {
  // 24 entries (8 per topic) sit directly in the root sec-wp-aaaaaa; its one child sec-wp-bbbbbb holds three alpha entries.
  // The tick inserts one more alpha entry (lands in bbbbbb), which grows the root's subtree past the recorded size.
  const topicVec = (t: string) => (t.includes("alpha") ? [1, 0, 0] : t.includes("beta") ? [0, 1, 0] : [0, 0, 1]);
  let splitCalls = 0;
  const hooks: { onSplit?: () => void | Promise<void> } = {};
  beforeEach(() => {
    splitCalls = 0;
    hooks.onSplit = undefined;
  });
  const splitEngine = {
    call: async (step: string, schema: { parse: (v: unknown) => unknown }, args: { prompt?: string }) => {
      if (step === "splitSection") {
        splitCalls++;
        await hooks.onSplit?.();
        const ids = (JSON.parse(String(args.prompt).split("Entries:\n")[1]) as Array<{ id: string }>).map((m) => m.id);
        return schema.parse({
          categories: ["alpha", "beta", "gamma"].map((n) => ({ name: `Topic ${n}`, ids: ids.filter((i) => i.includes(n)) })),
          doesnt_fit: [],
        });
      }
      if (step === "classifyToSection") return schema.parse({ section: "sec-wp-bbbbbb", confidence: "high" });
      if (step === "matchSubject") return schema.parse({ match: "new", reason: "different" });
      return schema.parse({
        title: "Alpha note",
        kind: { type: "fact" },
        summary: "A note about alpha.",
        detail: "Longer body text with more words about alpha.",
        confidence: "high",
        facets: {},
        properties: {},
        proposedRelations: [],
      });
    },
    usage: { summarize: () => ({}) },
  } as unknown as Engine;
  const topicEmbedder = { embed: async (t: string) => topicVec(t), shouldCompact: () => false, compact: () => 0 } as any;
  const seedId = (w: string, i: number) => `kb-wp-${w}${"0".repeat(6 - w.length)}${i}`; // 7 alphanumerics, the word kept so the stubs can group by it
  const seed = (dir: string) => {
    const sec = (id: string, parent: string | null, childIds: string[], depth: number, n: number) => ({
      id,
      domain: "wp",
      parent,
      depth,
      label: id,
      title: id,
      centroid: [1, 0, 0],
      memberCount: n,
      childIds,
      summary: "s",
      summaryHash: "h",
      dirty: false,
      memberCountAtLastLabel: n,
      created: "2026-10-01",
      updated: "2026-10-01",
    });
    writeSections(hubRoots(dir), [sec("sec-wp-aaaaaa", null, ["sec-wp-bbbbbb"], 0, 24), sec("sec-wp-bbbbbb", "sec-wp-aaaaaa", [], 1, 3)] as never);
    const eDir = join(dir, "kb", "base", "domains", "wp", "entries");
    mkdirSync(eDir, { recursive: true });
    const listed = new Map<string, string[]>();
    const put = (id: string, sec: string, word: string) => (
      listed.set(sec, [...(listed.get(sec) ?? []), id]),
      writeFileSync(join(eDir, `${id}.md`), `---\nid: ${id}\ndomain: wp\ntitle: ${id}\n---\n${word} ${id}\n`)
    );
    for (const w of ["alpha", "beta", "gamma"]) for (let i = 0; i < 8; i++) put(seedId(w, i), "sec-wp-aaaaaa", w);
    for (let i = 0; i < 3; i++) put(`kb-wp-leaf00${i}`, "sec-wp-bbbbbb", "alpha");
    const tree = readSections(hubRoots(dir)).map((s) => ({ ...s, entryIds: listed.get(String(s.id)) ?? [] }));
    writeSections(hubRoots(dir), tree); // the membership lives in _sections.json: a racing commit moves entries there
  };
  const dropAlpha = (dir: string, n = 9) => {
    const body = n === 9 ? "# Alpha note\n\nalpha" : `# Alpha note ${n}\n\nalpha ${n}`;
    mkdirSync(lane(dir), { recursive: true });
    writeFileSync(
      join(lane(dir), `topic-${n}-aaaaaaaaa${n}.md`),
      `---\nfrom: alpha\nden_topic_id: topic-${n}\ncontent_hash: ${contentHash(body)}\nprev_hash: null\ndomain_hint: wp\n---\n\n${body}\n`,
    );
  };
  const sectionOf = (dir: string, id: string) => membershipOf(servers[servers.length - 1]!.roots, "wp").map.get(id);

  it("an insert that grows a parent past the threshold splits it into topic sections on disk, and the judged record is saved", async () => {
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 40 }) });
    seed(dir);
    const judgedFile = ancestorJudgedFile(hub.roots);
    mkdirSync(dirname(judgedFile), { recursive: true });
    writeFileSync(judgedFile, JSON.stringify({ "sec-wp-aaaaaa": 10 })); // recorded at 10; the subtree is 27 and gets one more
    dropAlpha(dir);
    const events = followEvents(hub);
    await hub.runCuratorOnce();
    const secs = readSections(hub.roots);
    expect(secs.filter((s) => s.parent === "sec-wp-aaaaaa" && s.id !== "sec-wp-bbbbbb")).toHaveLength(3);
    const homes = ["alpha", "beta", "gamma"].map((w) => new Set(Array.from({ length: 8 }, (_, i) => sectionOf(dir, seedId(w, i)))));
    expect(homes.map((h) => h.size)).toEqual([1, 1, 1]);
    expect(new Set(homes.flatMap((h) => [...h])).size).toBe(3);
    expect(homes[0].has("sec-wp-aaaaaa")).toBe(false);
    expect(JSON.parse(readFileSync(judgedFile, "utf-8"))["sec-wp-aaaaaa"]).toBe(28); // 24 + 3 + the inserted entry
    expect(readFileSync(join(dir, "kb", "base", "domains", "wp", "_digest.json"), "utf8")).toContain(seedId("alpha", 0)); // mirrors learn the new membership from the digest
  }, 30_000);

  it("with no contributions at all, ticks still split an oversize section and the split is committed to the hub KB", async () => {
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 20 }) });
    seed(dir); // the root holds 24 direct entries; the lane is empty
    const events = followEvents(hub);
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "ran", processed: 0 });
    expect(readSections(hub.roots).filter((s) => s.parent === "sec-wp-aaaaaa" && s.id !== "sec-wp-bbbbbb")).toHaveLength(3);
    expect(sectionOf(dir, seedId("alpha", 0))).not.toBe("sec-wp-aaaaaa");
    expect(readFileSync(join(dir, "kb", "base", "domains", "wp", "_digest.json"), "utf8")).toContain(seedId("alpha", 0));
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "idle" }); // settled: nothing left to split
  }, 30_000);

  it("a corrupt judged record is read as empty: nothing is judged, every ancestor is just recorded", async () => {
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 40 }) });
    seed(dir);
    mkdirSync(dirname(ancestorJudgedFile(hub.roots)), { recursive: true });
    writeFileSync(ancestorJudgedFile(hub.roots), "{not json");
    dropAlpha(dir);
    await hub.runCuratorOnce();
    expect(splitCalls).toBe(0);
    expect(readSections(hub.roots)).toHaveLength(2);
    expect(JSON.parse(readFileSync(ancestorJudgedFile(hub.roots), "utf-8"))["sec-wp-aaaaaa"]).toBe(28);
  }, 30_000);

  it("an entry deleted or re-sectioned while the split is being judged is left alone", async () => {
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 40 }) });
    seed(dir);
    mkdirSync(dirname(ancestorJudgedFile(hub.roots)), { recursive: true });
    writeFileSync(ancestorJudgedFile(hub.roots), JSON.stringify({ "sec-wp-aaaaaa": 10 }));
    const eDir = join(dir, "kb", "base", "domains", "wp", "entries");
    hooks.onSplit = () => {
      // what kb-retire and a racing commit would do during the LLM call
      rmSync(join(eDir, `${seedId("beta", 0)}.md`));
      recordEntryMoves(hub.roots, [{ id: seedId("gamma", 0), to: "sec-wp-bbbbbb" }]);
    };
    dropAlpha(dir);
    await hub.runCuratorOnce(); // the racing move changed the tree under the judgement: this pass is abandoned
    hooks.onSplit = undefined;
    dropAlpha(dir, 8); // a tick that places an entry is what triggers the repair again
    await hub.runCuratorOnce(); // the next tick lands the rest
    expect(existsSync(join(eDir, `${seedId("beta", 0)}.md`))).toBe(false); // not resurrected
    expect(sectionOf(dir, seedId("gamma", 0))).toBe("sec-wp-bbbbbb"); // not overwritten
    expect(readSections(hub.roots).filter((s) => s.parent === "sec-wp-aaaaaa" && s.id !== "sec-wp-bbbbbb")).toHaveLength(3); // the rest of the split landed
    expect(sectionOf(dir, seedId("beta", 1))).not.toBe("sec-wp-aaaaaa");
  }, 30_000);

  it("a write that fails after the first moved entry leaves every entry in a section that exists, and no empty repair-created child", async () => {
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 40 }) });
    seed(dir);
    const eDir = join(dir, "kb", "base", "domains", "wp", "entries");
    // An entry whose id the commit path refuses (not 7 alphanumerics): its patch throws after the alpha entries (earlier in the scan) moved.
    writeFileSync(join(eDir, "kb-wp-beta-bad.md"), "---\nid: kb-wp-beta-bad\ndomain: wp\nsection: sec-wp-aaaaaa\ntitle: bad\n---\nbeta bad\n");
    mkdirSync(dirname(ancestorJudgedFile(hub.roots)), { recursive: true });
    writeFileSync(ancestorJudgedFile(hub.roots), JSON.stringify({ "sec-wp-aaaaaa": 10 }));
    dropAlpha(dir);
    await hub.runCuratorOnce();
    const ids = new Set(readSections(hub.roots).map((s) => String(s.id)));
    const secs = readdirSync(eDir).map((f) => sectionOf(dir, f.slice(0, -3)));
    expect(secs.filter((s) => !ids.has(String(s)))).toEqual([]); // no entry points at a missing section
    expect(secs.some((s) => s !== "sec-wp-aaaaaa" && s !== "sec-wp-bbbbbb")).toBe(true); // the failure really came after a move
    const made = readSections(hub.roots).filter((s) => s.parent === "sec-wp-aaaaaa" && s.id !== "sec-wp-bbbbbb");
    for (const s of made) expect(secs).toContain(String(s.id)); // no empty child left
  }, 30_000);

  it("an entry re-sectioned after the first check but before its own write is not overwritten", async () => {
    let first = true;
    let eDir = "";
    const hubRoots = () => servers[servers.length - 1]!.roots;
    const wrapWriter = (w: any) => ({
      ...w,
      appendLedger: async (...args: unknown[]) => {
        if (first) {
          // the first move is being written: a racing commit re-sections a later entry now
          first = false;
          recordEntryMoves(hubRoots(), [{ id: seedId("beta", 0), to: "sec-wp-bbbbbb" }]);
        }
        return w.appendLedger(...args);
      },
    });
    const { hub, dir } = await start({
      curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 40, wrapWriter }),
    });
    eDir = join(dir, "kb", "base", "domains", "wp", "entries");
    seed(dir);
    mkdirSync(dirname(ancestorJudgedFile(hub.roots)), { recursive: true });
    writeFileSync(ancestorJudgedFile(hub.roots), JSON.stringify({ "sec-wp-aaaaaa": 10 }));
    dropAlpha(dir);
    await hub.runCuratorOnce();
    expect(sectionOf(dir, seedId("beta", 0))).toBe("sec-wp-bbbbbb"); // not overwritten
    expect(sectionOf(dir, seedId("beta", 1))).not.toBe("sec-wp-aaaaaa"); // the rest of the split landed
    expect(readSections(hub.roots).filter((s) => s.parent === "sec-wp-aaaaaa" && s.id !== "sec-wp-bbbbbb")).toHaveLength(3);
  }, 30_000);

  it("a leftover empty child that an earlier repair created is removed on the next sweep", async () => {
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 40 }) });
    seed(dir);
    const secs = readSections(hub.roots);
    writeSections(hub.roots, [
      ...secs.map((s) => (s.id === "sec-wp-aaaaaa" ? { ...s, childIds: [...s.childIds, "sec-wp-cccccc"] } : s)),
      { ...secs[1], id: "sec-wp-cccccc", label: "sec-wp-cccccc", title: "sec-wp-cccccc", parent: "sec-wp-aaaaaa", childIds: [], entryIds: [], memberCount: 0 },
    ] as never);
    writeFileSync(join(dirname(ancestorJudgedFile(hub.roots)), "_ancestor-created.json"), JSON.stringify(["sec-wp-cccccc"]));
    dropAlpha(dir);
    await hub.runCuratorOnce();
    expect(
      readSections(hub.roots)
        .map((s) => String(s.id))
        .sort(),
    ).toEqual(["sec-wp-aaaaaa", "sec-wp-bbbbbb"]);
    expect(
      readLedger(hub.roots)
        .filter((e) => e.t === "section_removed")
        .map((e) => (e as { sectionId: string }).sectionId),
    ).toEqual(["sec-wp-cccccc"]); // a fold must not bring it back
  }, 30_000);

  it("a ledger append that fails mid-split leaves the disk tree and the ledger fold in agreement", async () => {
    let placed = 0;
    const wrapWriter = (w: any) => ({
      ...w,
      appendLedger: async (roots: unknown, events: Array<{ t: string }>) => {
        if (events.some((e) => e.t === "entry_placed") && ++placed === 2) throw new Error("ledger down");
        return w.appendLedger(roots, events);
      },
    });
    const { hub, dir } = await start({
      curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 40, wrapWriter }),
    });
    seed(dir);
    mkdirSync(dirname(ancestorJudgedFile(hub.roots)), { recursive: true });
    writeFileSync(ancestorJudgedFile(hub.roots), JSON.stringify({ "sec-wp-aaaaaa": 10 }));
    dropAlpha(dir);
    await hub.runCuratorOnce();
    const disk = readSections(hub.roots)
      .map((s) => String(s.id))
      .sort();
    const folded = foldSections(readLedger(hub.roots))
      .filter((s) => String(s.domain) === "wp")
      .map((s) => String(s.id))
      .sort();
    expect(folded).toEqual(disk);
  }, 30_000);

  it("KB_ANCESTOR_REPAIR=off leaves the tree alone", async () => {
    process.env.KB_ANCESTOR_REPAIR = "off";
    try {
      const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder, splitAbove: 40 }) });
      seed(dir);
      mkdirSync(dirname(ancestorJudgedFile(hub.roots)), { recursive: true });
      writeFileSync(ancestorJudgedFile(hub.roots), JSON.stringify({ "sec-wp-aaaaaa": 10 }));
      dropAlpha(dir);
      await hub.runCuratorOnce();
      expect(readSections(hub.roots)).toHaveLength(2);
      expect(splitCalls).toBe(0);
      expect(sectionOf(dir, seedId("alpha", 0))).toBe("sec-wp-aaaaaa");
    } finally {
      delete process.env.KB_ANCESTOR_REPAIR;
    }
  }, 30_000);

  it("a tick whose own split restructured the tree skips ancestor repair and leaves its baseline; the next tick that places an entry runs it", async () => {
    const { hub, dir } = await start({ curator: curatorOpts({ createEngine: () => splitEngine, getEmbedder: () => topicEmbedder }) }); // default threshold: the 24-entry root is oversized
    seed(dir);
    const judgedFile = ancestorJudgedFile(hub.roots);
    mkdirSync(dirname(judgedFile), { recursive: true });
    writeFileSync(judgedFile, JSON.stringify({ "sec-wp-aaaaaa": 10 })); // both are due: the root is oversized and its subtree grew past the record
    dropAlpha(dir);
    await hub.runCuratorOnce();
    expect(readSections(hub.roots).filter((s) => s.parent === "sec-wp-aaaaaa" && s.id !== "sec-wp-bbbbbb")).toHaveLength(3); // the sweep's own split
    expect(JSON.parse(readFileSync(judgedFile, "utf-8"))["sec-wp-aaaaaa"]).toBe(10); // ancestor repair did not run
    const body = "# Alpha two\n\nalpha two";
    writeFileSync(
      join(lane(dir), "topic-8-aaaaaaaaa8.md"),
      `---\nfrom: alpha\nden_topic_id: topic-8\ncontent_hash: ${contentHash(body)}\nprev_hash: null\ndomain_hint: wp\n---\n\n${body}\n`,
    );
    await hub.runCuratorOnce();
    expect(JSON.parse(readFileSync(judgedFile, "utf-8"))["sec-wp-aaaaaa"]).toBeGreaterThan(10); // now it ran and recorded the new size
  }, 30_000);
});
