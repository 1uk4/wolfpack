import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ingestUsage, readState } from "./ingest.js";
import { appendLedger, readLedger } from "./ledger.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "engine-usage-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const line = (ts: string, output: number): string =>
  JSON.stringify({
    ts,
    wolf: "howler",
    source: "engine",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    billing: "api",
    input: 10,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: 0.01,
    costSource: "reported",
  });

describe("ingestUsage scoped to one den", () => {
  it("writes the den's engine records to the ledger and adds only new ones on a re-run", async () => {
    const den = path.join(tmp, "den");
    const ledgerDir = path.join(tmp, "ledger");
    fs.mkdirSync(path.join(den, "usage"), { recursive: true });
    const log = path.join(den, "usage", "2026-11.jsonl");
    fs.writeFileSync(log, line("2026-11-19T10:00:00Z", 1) + "\n" + line("2026-11-19T10:01:00Z", 2) + "\n");
    const opts = {
      ledgerDir,
      wolvesRoot: path.join(tmp, "none"),
      hosts: [],
      dens: [{ den, wolf: "howler", host: "local" }],
    };

    const first = await ingestUsage(opts);
    expect(first.added.engine).toBe(2);
    expect(readLedger(ledgerDir)).toHaveLength(2);

    fs.appendFileSync(log, line("2026-11-20T09:00:00Z", 3) + "\n");
    const second = await ingestUsage(opts);
    expect(second.added.engine).toBe(1);
    expect(readLedger(ledgerDir)).toHaveLength(3);
  });

  it("carries stamped fields into the ledger and leaves an old row without them", async () => {
    const den = path.join(tmp, "den");
    const ledgerDir = path.join(tmp, "ledger");
    fs.mkdirSync(path.join(den, "usage"), { recursive: true });
    const stamped = { ...JSON.parse(line("2026-11-19T10:00:00Z", 1)), machine: "ranger", thread: "t-1", step: "observe", priceTable: "v1" };
    fs.writeFileSync(path.join(den, "usage", "2026-11.jsonl"), JSON.stringify(stamped) + "\n" + line("2026-11-19T10:01:00Z", 2) + "\n");
    await ingestUsage({ ledgerDir, wolvesRoot: path.join(tmp, "none"), hosts: [], dens: [{ den, wolf: "howler", host: "local" }] });
    const rows = readLedger(ledgerDir);
    expect(rows[0]).toMatchObject({ machine: "ranger", thread: "t-1", step: "observe", priceTable: "v1" });
    expect(Object.keys(rows[1]!)).not.toContain("step");
    expect(Object.keys(rows[1]!)).not.toContain("machine");
  });

  it("keeps other dens' stamps when a den-scoped run finishes", async () => {
    const ledgerDir = path.join(tmp, "ledger");
    const mk = (name: string, output: number): string => {
      const den = path.join(tmp, name);
      fs.mkdirSync(path.join(den, "usage"), { recursive: true });
      fs.writeFileSync(path.join(den, "usage", "2026-11.jsonl"), line(`2026-11-19T10:0${output}:00Z`, output) + "\n");
      return den;
    };
    const base = { ledgerDir, wolvesRoot: path.join(tmp, "none"), hosts: [] };
    const a = mk("a", 1);
    const b = mk("b", 2);
    await ingestUsage({ ...base, dens: [{ den: a, wolf: "a", host: "local" }] });
    await ingestUsage({ ...base, dens: [{ den: b, wolf: "b", host: "local" }] });
    expect(Object.keys(readState(ledgerDir).files).sort()).toEqual([path.join(a, "usage", "2026-11.jsonl"), path.join(b, "usage", "2026-11.jsonl")]);
  });
});

const require_ = createRequire(import.meta.url);
type Db = import("node:sqlite").DatabaseSync;
const openDb = (file: string): Db => {
  const { DatabaseSync } = require_("node:sqlite") as typeof import("node:sqlite");
  return new DatabaseSync(file);
};

const T0 = Date.parse("2026-11-20T10:00:00Z");

/** One entry record holding one assistant message (cost.total 0: priced from the catalog). */
const record = (model: string, ts: number, usage = { input: 1000, output: 2000, cacheRead: 10000, cacheWrite: 5000 }): string =>
  JSON.stringify({
    model: [{ role: "assistant", provider: "anthropic", model, timestamp: ts, usage: { ...usage, cost: { total: 0 } } }],
  });

const SCHEMA = `
  CREATE TABLE conversations (id INTEGER PRIMARY KEY, owner_conversation_id INTEGER, owner_task_id INTEGER, record TEXT);
  CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, record TEXT NOT NULL);
  INSERT INTO conversations (id) VALUES (1);
  INSERT INTO conversations (id, owner_conversation_id) VALUES (5, 1);`;

let writes = 0;
const giveDistinctFileTime = (den: string): void => {
  const at = new Date(T0 + ++writes * 1000);
  fs.utimesSync(path.join(den, "session.sqlite"), at, at);
};

/**
 * A den with a pi-durable session.sqlite: conversation 1 is the wolf, 5 a subagent child. With `registry`,
 * the child is also named in wolfd/child-threads.json.
 */
function makeDen(root: string, registry = true): string {
  const den = path.join(root, "den");
  fs.mkdirSync(den, { recursive: true });
  const db = openDb(path.join(den, "session.sqlite"));
  db.exec(SCHEMA);
  const ins = db.prepare("INSERT INTO entries VALUES (?, ?, ?)");
  ins.run(10, 1, record("claude-opus-5-5", T0));
  ins.run(11, 5, record("claude-sonnet-5-5", T0 + 300_000));
  db.close();
  giveDistinctFileTime(den);
  if (registry) {
    fs.mkdirSync(path.join(den, "wolfd"));
    fs.writeFileSync(
      path.join(den, "wolfd", "child-threads.json"),
      JSON.stringify({ threads: [{ id: "howler/sub-x", conversationId: "5", summary: { agent: "scout" }, child: {} }] }),
    );
  }
  return den;
}

const addEntry = (den: string, id: number, rec = record("claude-haiku-5-5", Date.parse("2026-11-21T10:00:00Z") + id * 60_000)): void => {
  const db = openDb(path.join(den, "session.sqlite"));
  db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(id, 1, rec);
  db.close();
  giveDistinctFileTime(den);
};

const optsFor = (den: string, ledgerDir: string) => ({ ledgerDir, wolvesRoot: "", hosts: [], dens: [{ den, wolf: "howler", host: "local" }] });

describe("ingestUsage reads the wolf's own session.sqlite", () => {
  it("adds notional-priced durable rows (main and subagent:<agent>), and none again on a re-run", async () => {
    const den = makeDen(tmp);
    const ledgerDir = path.join(tmp, "ledger");
    const opts = optsFor(den, ledgerDir);

    expect((await ingestUsage(opts)).added.durable).toBe(2);
    const rows = readLedger(ledgerDir).sort((a, b) => a.ts.localeCompare(b.ts));
    expect(rows.map((r) => [r.source, r.use, r.model, r.billing, r.costSource, r.input, r.output, r.cacheRead, r.cacheWrite])).toEqual([
      ["durable", "main", "claude-opus-5-5", "api", "computed", 1000, 2000, 10000, 5000],
      ["durable", "subagent:scout", "claude-sonnet-5-5", "api", "computed", 1000, 2000, 10000, 5000],
    ]);

    expect((await ingestUsage(opts)).added.durable).toBe(0);
    expect(readLedger(ledgerDir)).toHaveLength(2);
  });

  it("prices each current model from the catalog, cache read and write included", async () => {
    const den = path.join(tmp, "den");
    fs.mkdirSync(den);
    const db = openDb(path.join(den, "session.sqlite"));
    db.exec(SCHEMA);
    const models = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1"];
    models.forEach((m, i) => db.prepare("INSERT INTO entries VALUES (?, 1, ?)").run(i + 1, record(m, T0 + i * 60_000)));
    db.close();
    const ledgerDir = path.join(tmp, "ledger");
    await ingestUsage(optsFor(den, ledgerDir));
    // 1000 in, 2000 out, 10000 cache read, 5000 cache write at $/Mtok in the catalog:
    // opus 4/20/0.2/5, sonnet 2/10/0.1/2.5, haiku 0.1/0.5/0.01/0.125, fable 10/50/0.25/12.5
    const cost = Object.fromEntries(readLedger(ledgerDir).map((r) => [r.model, r.costUsd]));
    expect(cost["claude-opus-5-5"]).toBeCloseTo(0.071, 6);
    expect(cost["claude-sonnet-5-5"]).toBeCloseTo(0.0355, 6);
    expect(cost["claude-haiku-5-5"]).toBeCloseTo(0.001825, 6);
    expect(cost["claude-fable-5-1"]).toBeCloseTo(0.175, 6);
  });

  it("still ingests engine logs when the den has no session.sqlite", async () => {
    const den = path.join(tmp, "den");
    fs.mkdirSync(path.join(den, "usage"), { recursive: true });
    fs.writeFileSync(path.join(den, "usage", "2026-11.jsonl"), line("2026-11-19T10:00:00Z", 1) + "\n");
    const r = await ingestUsage(optsFor(den, path.join(tmp, "ledger")));
    expect(r.added).toMatchObject({ engine: 1, durable: 0 });
  });

  it("labels a child conversation missing from the registry subagent:unknown, never main", async () => {
    const den = makeDen(tmp, false);
    const ledgerDir = path.join(tmp, "ledger");
    await ingestUsage(optsFor(den, ledgerDir));
    expect(
      readLedger(ledgerDir)
        .map((r) => r.use)
        .sort(),
    ).toEqual(["main", "subagent:unknown"]);
  });

  it("attributes a child named only in an old-shape subagents.json (a den not yet migrated, or an older wolfd after a rollback)", async () => {
    const den = makeDen(tmp, false);
    fs.mkdirSync(path.join(den, "wolfd"));
    fs.writeFileSync(path.join(den, "wolfd", "subagents.json"), JSON.stringify({ children: [{ id: "howler/sub-x", conversationId: "5", agent: "scout" }] }));
    const ledgerDir = path.join(tmp, "ledger");
    await ingestUsage(optsFor(den, ledgerDir));
    expect(
      readLedger(ledgerDir)
        .map((r) => r.use)
        .sort(),
    ).toEqual(["main", "subagent:scout"]);
  });

  it("skips a corrupt record and still ingests the entries around it", async () => {
    const den = makeDen(tmp);
    addEntry(den, 12, '{"usage": not json');
    addEntry(den, 13);
    const ledgerDir = path.join(tmp, "ledger");
    expect((await ingestUsage(optsFor(den, ledgerDir))).added.durable).toBe(3);
  });

  it("drops a durable row a pi row already covers (same wolf, tokens, within seconds), keeps the rest", async () => {
    const den = makeDen(tmp);
    const ledgerDir = path.join(tmp, "ledger");
    // The pi launcher logged the opus call 2 s after the durable timestamp; the sonnet call has no pi twin.
    appendLedger(ledgerDir, [
      {
        id: "pi:old:1",
        ts: new Date(T0 + 2000).toISOString(),
        wolf: "howler",
        source: "pi",
        use: "main",
        provider: "acme-plugin",
        billing: "subscription",
        model: "claude-opus-5-5",
        input: 1000,
        output: 2000,
        cacheRead: 10000,
        cacheWrite: 5000,
        costUsd: 0.071,
        costSource: "notional",
      },
    ]);
    expect((await ingestUsage(optsFor(den, ledgerDir))).added.durable).toBe(1);
    expect(
      readLedger(ledgerDir)
        .map((r) => r.source + ":" + r.model)
        .sort(),
    ).toEqual(["durable:claude-sonnet-5-5", "pi:claude-opus-5-5"]);
  });
});

describe("ingestUsage on the wolf's own live store", () => {
  it("backfills first, then adds only entries written after, and none on a re-run", async () => {
    const den = makeDen(tmp);
    const ledgerDir = path.join(tmp, "ledger");
    const opts = optsFor(den, ledgerDir);
    expect((await ingestUsage(opts)).added.durable).toBe(2);
    addEntry(den, 12);
    expect((await ingestUsage(opts)).added.durable).toBe(1);
    expect((await ingestUsage(opts)).added.durable).toBe(0);
    expect(readLedger(ledgerDir)).toHaveLength(3);
  });

  it("re-reads from the start when the store was rebuilt (older first entry, then fewer entries)", async () => {
    const den = makeDen(tmp);
    const ledgerDir = path.join(tmp, "ledger");
    const opts = optsFor(den, ledgerDir);
    await ingestUsage(opts); // ids 10, 11
    const db = openDb(path.join(den, "session.sqlite"));
    db.exec("DELETE FROM entries");
    db.close();
    addEntry(den, 5);
    addEntry(den, 6);
    addEntry(den, 12); // newest id is past the mark, but 5 and 6 are below it
    expect((await ingestUsage(opts)).added.durable).toBe(3);

    const db2 = openDb(path.join(den, "session.sqlite"));
    db2.exec("DELETE FROM entries");
    db2.close();
    addEntry(den, 2); // newest id below the mark
    expect((await ingestUsage(opts)).added.durable).toBe(1);
  });

  it("refills after the ledger is wiped even though the state file survives", async () => {
    const den = makeDen(tmp);
    const ledgerDir = path.join(tmp, "ledger");
    const opts = optsFor(den, ledgerDir);
    await ingestUsage(opts);
    for (const f of fs.readdirSync(ledgerDir)) if (f.endsWith(".jsonl")) fs.rmSync(path.join(ledgerDir, f));
    expect((await ingestUsage(opts)).added.durable).toBe(2);
  });

  it("ends the ingest early without throwing when the store is locked, and catches up once it is free", async () => {
    const den = makeDen(tmp);
    const ledgerDir = path.join(tmp, "ledger");
    const opts = optsFor(den, ledgerDir);
    const writer = openDb(path.join(den, "session.sqlite"));
    writer.exec("BEGIN EXCLUSIVE");
    const busy = await ingestUsage(opts);
    writer.exec("COMMIT");
    writer.close();
    expect(busy.added.durable).toBe(0);
    expect((await ingestUsage(opts)).added.durable).toBe(2);
  });

  it("lets other work run while reading a large store, and leaves an entry added meanwhile to the next run", async () => {
    const den = makeDen(tmp);
    const db = openDb(path.join(den, "session.sqlite"));
    db.exec("BEGIN");
    const ins = db.prepare("INSERT INTO entries VALUES (?, 1, ?)");
    for (let id = 100; id < 1098; id++) ins.run(id, record("claude-haiku-5-5", T0 + id * 1000));
    db.exec("COMMIT");
    db.close();
    const beforeAnyLaterWrite = new Date(T0);
    fs.utimesSync(path.join(den, "session.sqlite"), beforeAnyLaterWrite, beforeAnyLaterWrite);
    const opts = optsFor(den, path.join(tmp, "ledger"));
    let turns = 0;
    let done = false;
    const other = (): void => {
      if (done) return;
      if (++turns === 2) addEntry(den, 5000);
      setImmediate(other);
    };
    setImmediate(other);
    const first = await ingestUsage(opts);
    done = true;
    expect(turns).toBeGreaterThanOrEqual(4);
    expect(first.added.durable).toBe(1000);
    expect((await ingestUsage(opts)).added.durable).toBe(1);
  });

  it("reads a mirrored host's store whole, and does not read the local host's own den through the hosts path", async () => {
    const root = path.join(tmp, "wolves");
    makeDen(path.join(root, "vps", "w1"));
    makeDen(path.join(root, "local", "howler"));
    const r = await ingestUsage({
      ledgerDir: path.join(tmp, "ledger"),
      wolvesRoot: root,
      hosts: ["vps", "local"],
      localHost: "local",
    });
    expect(r.added.durable).toBe(2);
    expect(readLedger(path.join(tmp, "ledger")).every((e) => e.id?.startsWith("durable:vps/w1:"))).toBe(true);
  });
});

const blanked = (rows: string[], i: number): string => rows.map((r, n) => (n === i ? " ".repeat(r.length) : r)).join("\n") + "\n";

describe("ingestUsage against a ledger that changed since its last run", () => {
  const setup = () => {
    const den = path.join(tmp, "den");
    const ledgerDir = path.join(tmp, "ledger");
    fs.mkdirSync(path.join(den, "usage"), { recursive: true });
    const log = path.join(den, "usage", "2026-11.jsonl");
    const opts = { ledgerDir, wolvesRoot: path.join(tmp, "none"), hosts: [], dens: [{ den, wolf: "howler", host: "local" }] };
    let calls = 0;
    const call = (): void => fs.appendFileSync(log, line(`2026-11-19T10:00:0${++calls}Z`, calls) + "\n");
    const ledger = path.join(ledgerDir, "2026-11.jsonl");
    const outputs = (): number[] => readLedger(ledgerDir).map((e) => e.output);
    return { opts, call, ledger, ledgerDir, outputs };
  };

  it("does not add a row another writer appended, whole or still missing its newline", async () => {
    const { opts, call, ledger, outputs } = setup();
    call();
    await ingestUsage(opts);
    const other = path.join(tmp, "other");
    call();
    call();
    await ingestUsage({ ...opts, ledgerDir: other });
    const [, second, third] = fs.readFileSync(path.join(other, "2026-11.jsonl"), "utf8").split("\n");
    fs.appendFileSync(ledger, `${second}\n${third}`);

    expect((await ingestUsage(opts)).added.engine).toBe(0);
    fs.appendFileSync(ledger, "\n");
    call();
    expect((await ingestUsage(opts)).added.engine).toBe(1);
    expect(outputs()).toEqual([1, 2, 3, 4]);
  });

  it("starts a new line when the ledger's last one was cut off, so the next row is readable", async () => {
    const { opts, call, ledger, outputs } = setup();
    call();
    await ingestUsage(opts);
    fs.appendFileSync(ledger, '{"id":"cut');
    call();
    await ingestUsage(opts);
    expect(outputs()).toEqual([1, 2]);
    expect((await ingestUsage(opts)).added.engine).toBe(0);
  });

  it.each([
    ["rewritten in place and grown", (file: string, rows: string[]) => fs.writeFileSync(file, `${rows[1]}\n` + "\n".repeat(2000)), 2],
    ["truncated", (file: string, rows: string[]) => fs.truncateSync(file, Buffer.byteLength(`${rows[0]}\n`)), 2],
    ["deleted", (file: string) => fs.rmSync(file), 2],
    ["replaced by another file", (file: string, rows: string[]) => (fs.writeFileSync(`${file}.new`, blanked(rows, 2)), fs.renameSync(`${file}.new`, file)), 5],
    ["changed past its first bytes and grown", (file: string, rows: string[]) => fs.writeFileSync(file, blanked(rows, 4)), 5],
  ])("puts back the rows lost when a month file is %s", async (_name, change, before) => {
    const { opts, call, ledger, outputs } = setup();
    for (let i = 0; i < before; i++) call();
    await ingestUsage(opts);
    await ingestUsage(opts);
    change(ledger, fs.readFileSync(ledger, "utf8").split("\n"));
    call();
    await ingestUsage(opts);
    expect(outputs().sort()).toEqual(Array.from({ length: before + 1 }, (_, i) => i + 1));
  });

  it("knows a row whose multi-byte id straddles the first megabyte of a large ledger", async () => {
    const { opts, ledger, ledgerDir } = setup();
    fs.writeFileSync(
      path.join(opts.dens[0]!.den, "usage", "2026-11.jsonl"),
      JSON.stringify({ ...JSON.parse(line("2026-11-19T10:00:00Z", 1)), wolf: "h\u00f6wler" }) + "\n",
    );
    await ingestUsage({ ...opts, ledgerDir: path.join(tmp, "other") });
    const row = fs.readFileSync(path.join(tmp, "other", "2026-11.jsonl"), "utf8");
    const split = Buffer.from(row).indexOf("engine:h") + "engine:h".length;
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(ledger, " ".repeat(1024 * 1024 - 2 - split) + "\n" + row);
    expect((await ingestUsage(opts)).added.engine).toBe(0);
  });

  it("rebuilds after a ledger was rewritten while it was being read", async () => {
    const { opts, call, ledger, ledgerDir } = setup();
    call();
    await ingestUsage({ ...opts, ledgerDir: path.join(tmp, "other") });
    const row = fs.readFileSync(path.join(tmp, "other", "2026-11.jsonl"), "utf8");
    const pad = " ".repeat(300) + "\n";
    const rest = " ".repeat(1024 * 1024) + "\n";
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(ledger, pad + row + rest);
    const read = fs.readSync;
    let rewritten = false;
    const spy = vi.spyOn(fs, "readSync").mockImplementation(((...args: Parameters<typeof read>) => {
      const n = read(...args);
      if (!rewritten && n === 1024 * 1024) {
        rewritten = true;
        fs.writeFileSync(ledger, pad + " ".repeat(row.length - 1) + "\n" + rest + "\n");
      }
      return n;
    }) as typeof read);
    await ingestUsage(opts);
    spy.mockRestore();
    call();
    expect((await ingestUsage(opts)).added.engine).toBe(2);
  });
});
