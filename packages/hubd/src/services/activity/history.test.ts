import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActivityRecord } from "@wolfpack/protocol";
import { createActivityHistory } from "./history.js";
import { createActivityStore } from "./store.js";
import { hubRoots } from "../../ports/layout.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const mk = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-act-store-"));
  dirs.push(d);
  return d;
};
const JAN = Date.UTC(2027, 0, 15, 12);
const FEB = Date.UTC(2027, 1, 2, 12);
const rec = (id: string, ts: number, over: Partial<ActivityRecord> = {}): ActivityRecord => ({
  v: 1,
  id,
  ts,
  verb: "curate-done",
  actor: { kind: "hub", title: "curator" },
  ...over,
});

describe("activity store", () => {
  it("stores a replayed id once, also after a restart and across the month boundary", () => {
    const dir = mk();
    let now = JAN;
    const a = createActivityStore({ dataDir: dir, now: () => now });
    expect(a.append(rec("e1", 1))).toBe("stored");
    expect(a.append(rec("e1", 1))).toBe("duplicate");
    now = FEB; // month rolled over; e1 sits in the January file
    const b = createActivityStore({ dataDir: dir, now: () => now });
    expect(b.append(rec("e1", 1))).toBe("duplicate");
    expect(b.append(rec("e2", 2))).toBe("stored");
    expect(
      b
        .readAll()
        .map((r) => r.id)
        .sort(),
    ).toEqual(["e1", "e2"]);
  });

  it("keeps a row on disk the moment append returns (no later step is needed)", () => {
    const dir = mk();
    createActivityStore({ dataDir: dir, now: () => JAN }).append(rec("e1", 5));
    const fresh = createActivityStore({ dataDir: dir, now: () => JAN });
    expect(fresh.readAll()).toEqual([rec("e1", 5)]);
    expect(fresh.sizeBytes()).toBeGreaterThan(0);
  });

  it("rejects a row that is not a persisted verb", () => {
    const s = createActivityStore({ dataDir: mk(), now: () => JAN });
    expect(s.append({ ...rec("e1", 1), verb: "thread-active" } as never)).toBe("invalid");
  });

  it("forgets the oldest ids past the recent-set limit", () => {
    const s = createActivityStore({ dataDir: mk(), now: () => JAN, recentMax: 2 });
    for (const id of ["a", "b", "c"]) s.append(rec(id, 1));
    expect(s.append(rec("c", 1))).toBe("duplicate");
    expect(s.append(rec("a", 1))).toBe("stored");
  });
});

describe("activity history reader", () => {
  const setup = () => {
    const dir = mk();
    const store = createActivityStore({ dataDir: dir, now: () => JAN });
    const roots = hubRoots(dir);
    mkdirSync(join(dir, "ledger"), { recursive: true });
    return { dir, store, roots };
  };

  it("merges activity, work and KB rows by (ts, id), newest first, and pages with an opaque cursor", () => {
    const { dir, store, roots } = setup();
    store.append(rec("b", 2000, { target: { kind: "domain", id: "acme" }, domain: "acme" }));
    store.append(rec("a", 2000));
    appendFileSync(
      join(dir, "ledger", "work-events.jsonl"),
      JSON.stringify({ type: "work.staged", id: "work-acme-Xk3Lm9Q", at: new Date(3000).toISOString(), to: "shipped", by: "alpha" }) + "\n",
    );
    appendFileSync(
      join(dir, "ledger", "events.jsonl"),
      JSON.stringify({ t: "entry_retired", id: "k1", at: new Date(1000).toISOString(), entryId: "kb-acme-E1" }) + "\n",
    );
    const h = createActivityHistory({ roots, store, workspaceOf: (d) => d, workDomainOf: () => "acme", entryDomainOf: () => "acme" });
    const all = h.read({});
    expect(all.rows.map((r) => `${r.source}:${r.ts}:${r.id}`)).toEqual([
      "work:3000:work:work-acme-Xk3Lm9Q:work.staged:" + new Date(3000).toISOString(),
      "activity:2000:b",
      "activity:2000:a",
      "kb:1000:k1",
    ]);
    const p1 = h.read({ limit: 2 });
    expect(p1.rows.map((r) => r.id)).toEqual(["work:work-acme-Xk3Lm9Q:work.staged:" + new Date(3000).toISOString(), "b"]);
    const p2 = h.read({ limit: 2, cursor: p1.nextCursor });
    expect(p2.rows.map((r) => r.id)).toEqual(["a", "k1"]);
    expect(p2.nextCursor).toBeUndefined();
  });

  it("reads the sources once while nothing changed, and again after an append or a ledger write", () => {
    const { dir, store, roots } = setup();
    let reads = 0;
    const counting = { append: store.append, sizeBytes: store.sizeBytes, readAll: () => (reads++, store.readAll()) };
    store.append(rec("a", 10));
    const h = createActivityHistory({ roots, store: counting, workspaceOf: () => undefined });
    expect(h.read({}).rows.map((r) => r.id)).toEqual(["a"]);
    h.read({ limit: 1 });
    expect(reads).toBe(1);
    store.append(rec("b", 20));
    expect(h.read({}).rows.map((r) => r.id)).toEqual(["b", "a"]);
    expect(reads).toBe(2);
    appendFileSync(
      join(dir, "ledger", "events.jsonl"),
      JSON.stringify({ t: "entry_retired", id: "k1", at: new Date(30).toISOString(), entryId: "kb-acme-E1" }) + "\n",
    );
    expect(h.read({}).rows.map((r) => r.id)).toEqual(["k1", "b", "a"]);
    expect(reads).toBe(3);
  });

  it("resolves workspace at read time and filters by workspace set", () => {
    const { store, roots } = setup();
    store.append(rec("a", 10, { domain: "acme" }));
    store.append(rec("b", 20, { domain: "demo" }));
    store.append(rec("c", 30)); // no domain: no workspace
    const h = createActivityHistory({ roots, store, workspaceOf: (d) => (d === "acme" ? "ws-one" : undefined) });
    expect(h.read({}).rows.map((r) => [r.id, r.workspace])).toEqual([
      ["c", undefined],
      ["b", undefined],
      ["a", "ws-one"],
    ]);
    expect(h.read({ workspaces: new Set(["ws-one"]) }).rows.map((r) => r.id)).toEqual(["a"]);
    expect(h.read({ workspaces: new Set() }).rows).toEqual([]);
  });

  it("filters by verb, actor, target and time window", () => {
    const { store, roots } = setup();
    store.append(rec("a", 10, { verb: "shipped", actor: { kind: "wolf", wolf: "alpha" }, target: { kind: "work-item", id: "work-acme-Xk3Lm9Q" } }));
    store.append(rec("b", 20, { verb: "bound", actor: { kind: "wolf", wolf: "ranger" } }));
    store.append(rec("c", 30));
    const h = createActivityHistory({ roots, store, workspaceOf: () => undefined });
    expect(h.read({ verb: "shipped" }).rows.map((r) => r.id)).toEqual(["a"]);
    expect(h.read({ actor: "ranger" }).rows.map((r) => r.id)).toEqual(["b"]);
    expect(h.read({ actor: "wolf" }).rows.map((r) => r.id)).toEqual(["b", "a"]); // actor kind matches too
    expect(h.read({ actor: "hub" }).rows.map((r) => r.id)).toEqual(["c"]);
    expect(h.read({ target: { kind: "work-item", id: "work-acme-Xk3Lm9Q" } }).rows.map((r) => r.id)).toEqual(["a"]);
    expect(h.read({ since: 15, until: 25 }).rows.map((r) => r.id)).toEqual(["b"]);
  });

  it("without work or KB ledgers returns only the local activity rows", () => {
    const { store, roots } = setup();
    store.append(rec("a", 10));
    writeFileSync(join(roots.denLocal, "ledger", "events.jsonl"), "not json\n");
    expect(
      createActivityHistory({ roots, store, workspaceOf: () => undefined })
        .read({})
        .rows.map((r) => r.id),
    ).toEqual(["a"]);
  });
});
