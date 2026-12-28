import { describe, it, expect, beforeEach, vi } from "vitest";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, appendFileSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { KbRoots } from "../shared/index.js";
import {
  commitWorkItem,
  resolveWorkItem,
  listWorkItems,
  appendWorkLedger,
  readWorkLedger,
  loadWorkState,
  withLedgerAttribution,
  readWorkRevisions,
  runWorkTransaction,
  flushWorkTransaction,
  parseWorkRevision,
} from "./work-store.js";
import { WorkId, WolfId, type WorkItem, type WorkEvent } from "@wolfpack/kb-core/work";
import { DomainId, Slug, IsoDate } from "@wolfpack/kb-core/knowledge";
import { setWorkLedgerCache, RENDERED_KEYS, renderWorkItem } from "./work-store.js";
import { workLedgerFile } from "../shared/index.js";

// Lets a test play another process: runs just before our own append hits the file.
const beforeAppend = vi.hoisted(() => ({ hook: undefined as undefined | (() => void) }));
vi.mock("node:fs", async (orig) => {
  const actual = await orig<typeof import("node:fs")>();
  return {
    ...actual,
    appendFileSync: ((...a: Parameters<typeof actual.appendFileSync>) => {
      const h = beforeAppend.hook;
      beforeAppend.hook = undefined;
      h?.();
      return actual.appendFileSync(...a);
    }) as typeof actual.appendFileSync,
  };
});

function makeRoots(): KbRoots {
  const base = mkdtempSync(join(tmpdir(), "kb-work-test-"));
  return {
    kbBase: join(base, "base"),
    opsRoot: join(base, "ops"),
    denLocal: join(base, "den"),
  };
}

const testItem: WorkItem = {
  id: WorkId.parse("work-acme-Ft00001"),
  nodeType: "work",
  kind: "feature",
  domain: DomainId.parse("acme"),
  area: Slug.parse("marketing"),
  title: "referral program",
  summary: null,
  stage: "plan",
  assignee: WolfId.parse("owner"),
  successCriteria: "users can redeem referral codes",
  partOf: null,
  dependsOn: [],
  blocks: [],
  graduated: null,
  container: false,
  standing: false,
  scheduledFor: null,
  durationMinutes: null,
  log: [],
  created: IsoDate.parse("2026-10-09"),
  updated: IsoDate.parse("2026-10-09"),
};

describe("work-store", () => {
  let roots: KbRoots;
  beforeEach(() => {
    roots = makeRoots();
  });

  describe("commitWorkItem + resolveWorkItem", () => {
    it("round-trips a work item through markdown", () => {
      commitWorkItem(roots, testItem);
      const resolved = resolveWorkItem(roots, "acme", "work-acme-Ft00001");
      expect(resolved!.item.id).toBe("work-acme-Ft00001");
      expect(resolved!.item.kind).toBe("feature");
      expect(resolved!.item.area).toBe("marketing");
      expect(resolved!.item.title).toBe("referral program");
      expect(resolved!.item.successCriteria).toBe("users can redeem referral codes");
    });

    it("preserves body content", () => {
      commitWorkItem(roots, testItem, "Custom plan content here.");
      const resolved = resolveWorkItem(roots, "acme", "work-acme-Ft00001");
      expect(resolved!.body).toContain("Custom plan content here.");
    });

    it("writes a single H1 (the current title) even when the body carries an old one", () => {
      commitWorkItem(roots, testItem, "# referral program v1\n\n# referral program\n\n## Plan\nx\n");
      const file = readFileSync(resolveWorkItem(roots, "acme", "work-acme-Ft00001")!.filePath, "utf8");
      expect(file.match(/^# /gm)).toEqual(["# "]);
      expect(file).toContain("# referral program\n\n## Plan\nx");
    });
  });

  describe("listWorkItems", () => {
    it("returns empty for non-existent domain", () => {
      expect(listWorkItems(roots, "nonexistent")).toEqual([]);
    });

    it("lists committed items", () => {
      commitWorkItem(roots, testItem);
      const ids = listWorkItems(roots, "acme");
      expect(ids).toContain("work-acme-Ft00001");
    });
  });

  describe("work ledger", () => {
    it("appends and reads events", () => {
      const events: WorkEvent[] = [
        {
          type: "work.created",
          id: WorkId.parse("work-acme-Ft00001"),
          at: "2026-10-09 10:00",
          kind: "feature",
          domain: DomainId.parse("acme"),
          title: "referral program",
          assignee: WolfId.parse("owner"),
          area: Slug.parse("marketing"),
          partOf: null,
          successCriteria: null,
          stage: "plan",
          container: false,
        },
        {
          type: "work.staged",
          id: WorkId.parse("work-acme-Ft00001"),
          at: "2026-10-09 11:00",
          to: "in_build",
        },
      ];

      appendWorkLedger(roots, events);
      const read = readWorkLedger(roots);
      expect(read).toHaveLength(2);
      expect(read[0].type).toBe("work.created");
      expect(read[1].type).toBe("work.staged");
    });

    it("loadWorkState folds the ledger", () => {
      const events: WorkEvent[] = [
        {
          type: "work.created",
          id: WorkId.parse("work-acme-Ft00001"),
          at: "2026-10-09 10:00",
          kind: "feature",
          domain: DomainId.parse("acme"),
          title: "referral program",
          assignee: WolfId.parse("owner"),
          area: null,
          partOf: null,
          successCriteria: null,
          stage: "plan",
          container: false,
        },
      ];
      appendWorkLedger(roots, events);
      const state = loadWorkState(roots);
      expect(state.size).toBe(1);
      expect(state.get(WorkId.parse("work-acme-Ft00001"))!.title).toBe("referral program");
    });

    it("a caller mutating a loaded item does not change what the next load returns", () => {
      const id = WorkId.parse("work-acme-Ft00001");
      appendWorkLedger(roots, [
        {
          type: "work.created",
          id,
          at: "2026-10-09 10:00",
          kind: "feature",
          domain: DomainId.parse("acme"),
          title: "referral program",
          assignee: WolfId.parse("owner"),
          area: null,
          partOf: null,
          successCriteria: null,
          stage: "plan",
          container: false,
        },
        { type: "work.graduated", id, at: "2026-10-09 11:00" },
      ]);
      const first = loadWorkState(roots).get(id)!;
      delete (first as { graduated?: unknown }).graduated;
      first.title = "changed";
      const again = loadWorkState(roots).get(id)!;
      expect(again.title).toBe("referral program");
      expect(again.graduated).toBe("2026-10-09");
    });

    it("a foreign append racing our own append is not lost from the next read", () => {
      const ev = (id: string, at: string): WorkEvent => ({ type: "work.staged", id: WorkId.parse(id), at, to: "in_build" });
      appendWorkLedger(roots, [ev("work-acme-Ft00001", "2026-10-09 10:00")]);
      expect(readWorkLedger(roots)).toHaveLength(1); // cache is current
      beforeAppend.hook = () => appendFileSync(workLedgerFile(roots), JSON.stringify(ev("work-acme-Ft00002", "2026-10-09 10:30")) + "\n");
      appendWorkLedger(roots, [ev("work-acme-Ft00003", "2026-10-09 11:00")]);
      expect(readWorkLedger(roots).map((e) => e.id)).toEqual(["work-acme-Ft00001", "work-acme-Ft00002", "work-acme-Ft00003"]);
    });

    it("appending to a ledger whose last line lacks a newline leaves no cached ghost event", () => {
      const ev = (id: string): WorkEvent => ({ type: "work.staged", id: WorkId.parse(id), at: "2026-10-09 10:00", to: "in_build" });
      appendWorkLedger(roots, [ev("work-acme-Ft00001")]);
      const file = workLedgerFile(roots);
      writeFileSync(file, readFileSync(file, "utf-8").trimEnd()); // no trailing newline
      expect(readWorkLedger(roots)).toHaveLength(1);
      appendWorkLedger(roots, [ev("work-acme-Ft00002")]);
      const cached = readWorkLedger(roots);
      setWorkLedgerCache(false);
      const fresh = readWorkLedger(roots);
      setWorkLedgerCache(true);
      expect(cached).toEqual(fresh);
    });

    it("returns empty state for non-existent ledger", () => {
      expect(loadWorkState(roots).size).toBe(0);
    });

    describe("transaction fold memo", () => {
      const created = (id: string): WorkEvent =>
        ({
          type: "work.created",
          id: WorkId.parse(id),
          at: "2026-10-09 10:00",
          kind: "task",
          domain: DomainId.parse("acme"),
          title: id,
          assignee: WolfId.parse("owner"),
          area: null,
          partOf: null,
          successCriteria: null,
          stage: "plan",
          container: false,
        }) as WorkEvent;
      const keys = (): string[] => [...loadWorkState(roots).keys()].sort();

      it("a foreign append between the in-transaction fold and the flush is seen by the next read", () => {
        appendWorkLedger(roots, [created("work-acme-Ft00001")]);
        const { tx } = runWorkTransaction(roots, () => {
          appendWorkLedger(roots, [created("work-acme-Ft00002")]);
          loadWorkState(roots); // memoises the fold of file + pending
        });
        beforeAppend.hook = () => appendFileSync(workLedgerFile(roots), JSON.stringify(created("work-acme-Ft00003")) + "\n");
        flushWorkTransaction(tx);
        expect(keys()).toEqual(["work-acme-Ft00001", "work-acme-Ft00002", "work-acme-Ft00003"]);
      });

      it("a transaction whose fn throws leaves no fold behind", () => {
        appendWorkLedger(roots, [created("work-acme-Ft00001")]);
        loadWorkState(roots);
        expect(() =>
          runWorkTransaction(roots, () => {
            appendWorkLedger(roots, [created("work-acme-Ft00002")]);
            loadWorkState(roots);
            throw new Error("boom");
          }),
        ).toThrow("boom");
        const next = keys();
        setWorkLedgerCache(false);
        const fresh = keys();
        setWorkLedgerCache(true);
        expect(next).toEqual(["work-acme-Ft00001"]);
        expect(next).toEqual(fresh);
      });
    });
  });
});

describe("generated log section", () => {
  it("strips stacked generated logs and keeps the written document", async () => {
    const { stripGeneratedLog } = await import("./work-store.js");
    const body = "## Plan\n\nkeep this\n\n## Log\n\n- **2026-10-10 10:00** — a\n\n## Log\n\n- **2026-10-10 10:00** — a\n- **2026-10-10 11:00** — b\n";
    expect(stripGeneratedLog(body)).toBe("## Plan\n\nkeep this");
    expect(stripGeneratedLog("## Plan\n\n## Logistics\n\ntext")).toBe("## Plan\n\n## Logistics\n\ntext");
  });

  it("re-rendering is idempotent; the rendered revision is the ledger's count of writes, not a counter in the file", () => {
    const roots = makeRoots();
    const item = { ...testItem } as any;
    const id = item.id as WorkId;
    // two ledger writes: the first holds two events (one write), the second one event
    appendWorkLedger(roots, [
      {
        type: "work.created",
        id,
        at: "2026-01-01 10:00",
        kind: "feature",
        domain: item.domain,
        title: "t",
        assignee: item.assignee,
        area: null,
        partOf: null,
        successCriteria: null,
        stage: "plan",
      },
      { type: "work.staged", id, at: "2026-01-01 10:00", to: "approved" },
    ]);
    appendWorkLedger(roots, [{ type: "work.content", id, at: "2026-01-01 10:01", what: "record" }]);
    expect(readWorkRevisions(roots).get(id)).toBe(2);
    commitWorkItem(roots, item, "## Plan\n\nbody");
    const once = readFileSync(resolveWorkItem(roots, item.domain, item.id)!.filePath, "utf8");
    commitWorkItem(roots, item, resolveWorkItem(roots, item.domain, item.id)!.body);
    const twice = readFileSync(resolveWorkItem(roots, item.domain, item.id)!.filePath, "utf8");
    expect(once).toContain("\nrevision: 2\n");
    expect(twice).toBe(once); // re-rendering moves nothing: the ledger did not change
    expect(once).not.toContain("## Log"); // the generated Log section is gone (F7-4): notes are Record lines
  });
});

describe("revision of an item the ledger did not create", () => {
  it("a seed or legacy .md-only item is at revision 1; its first ledger write makes 2, so the ETag changes", () => {
    const roots = makeRoots();
    const item = { ...testItem } as any;
    const id = item.id as WorkId;
    commitWorkItem(roots, item, "## Plan\n\nbody"); // a file with no ledger line
    expect(readWorkRevisions(roots).get(id) ?? 1).toBe(1);
    appendWorkLedger(roots, [{ type: "work.staged", id, at: "2026-01-01 10:00", to: "approved" }]);
    expect(readWorkRevisions(roots).get(id)).toBe(2);
    appendWorkLedger(roots, [{ type: "work.staged", id, at: "2026-01-01 10:01", to: "shipped" }]);
    expect(readWorkRevisions(roots).get(id)).toBe(3);
  });
});

describe("ledger attribution at append time", () => {
  it("merges by/tokenId/hostId into each event in the single append, never over an existing field, and never rewrites", () => {
    const roots = makeRoots();
    const id = WorkId.parse("work-acme-Ft00002");
    appendWorkLedger(roots, [{ type: "work.noted", id, at: "2026-01-01", text: "before" }]);
    const file = join(roots.denLocal, "ledger", "work-events.jsonl");
    const before = readFileSync(file, "utf8");
    withLedgerAttribution({ by: "host-a", tokenId: "tok1", hostId: "h1" }, () => {
      appendWorkLedger(roots, [
        { type: "work.noted", id, at: "2026-01-02", text: "x" },
        { type: "work.noted", id, at: "2026-01-03", text: "y", by: "keeps-own" },
      ]);
    });
    const after = readFileSync(file, "utf8");
    expect(after.startsWith(before)).toBe(true); // earlier bytes untouched: append only
    const lines = after
      .slice(before.length)
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ by: "host-a", tokenId: "tok1", hostId: "h1" });
    expect(lines[1]).toMatchObject({ by: "keeps-own", tokenId: "tok1", hostId: "h1" });
    expect(JSON.parse(before.trim())).not.toHaveProperty("by");
    // outside the scope nothing is stamped
    appendWorkLedger(roots, [{ type: "work.noted", id, at: "2026-01-04", text: "z" }]);
    expect(
      readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .at(-1),
    ).not.toHaveProperty("by");
  });
});

describe("withLedgerAttribution is sync-only", () => {
  it("throws when fn returns a thenable", () => {
    expect(() => withLedgerAttribution({ by: "x" }, (() => Promise.resolve(1)) as () => unknown)).toThrow(/synchronous/);
  });
});

describe("flushWorkTransaction rendered revision", () => {
  const mk = (id: string): WorkEvent =>
    ({
      type: "work.created",
      id: WorkId.parse(id),
      at: "2026-10-09 10:00",
      kind: "task",
      domain: DomainId.parse("acme"),
      title: id,
      assignee: WolfId.parse("owner"),
      area: null,
      partOf: null,
      successCriteria: null,
      stage: "plan",
      container: false,
    }) as WorkEvent;
  const staged = (id: string, to: string, w?: string): WorkEvent =>
    ({ type: "work.staged", id: WorkId.parse(id), at: "2026-10-09 10:01", to, ...(w ? { w } : {}) }) as WorkEvent;
  const rendered = (roots: KbRoots, id: string): number => parseWorkRevision(readFileSync(resolveWorkItem(roots, "acme", id)!.filePath, "utf8"));

  it("equals the full ledger count: several events of one id, a new item, an item with caller-set write ids", () => {
    const roots = makeRoots();
    const a = "work-acme-Ft00001",
      b = "work-acme-Ft00002";
    appendWorkLedger(roots, [mk(a)]);
    const flush = (fn: () => void): void => void flushWorkTransaction(runWorkTransaction(roots, fn).tx);
    flush(() => appendWorkLedger(roots, [staged(a, "approved"), staged(a, "in_build"), staged(a, "blocked")])); // one write, three events
    flush(() => appendWorkLedger(roots, [mk(b), staged(b, "approved")])); // new item
    flush(() => appendWorkLedger(roots, [staged(a, "live", "w-one"), staged(a, "shipped", "w-two")])); // two caller-set writes
    for (const id of [a, b]) expect(rendered(roots, id)).toBe(readWorkRevisions(roots).get(id));
    expect([readWorkRevisions(roots).get(a), readWorkRevisions(roots).get(b)]).toEqual([4, 1]);
  });
});

describe("frontmatter carried through a rewrite (work-wolfpack-J9FbhqR)", () => {
  const roots = () => makeRoots();
  const fileOf = (r: KbRoots) => join(r.kbBase, "..", "x");
  void fileOf;
  const rewrite = (raw: string, item: WorkItem = testItem) => {
    const r = roots();
    commitWorkItem(r, item);
    const path = resolveWorkItem(r, "acme", item.id as string)!.filePath;
    writeFileSync(path, raw);
    commitWorkItem(r, item);
    return { r, path, out: readFileSync(path, "utf-8") };
  };
  const head = '---\nid: work-acme-Ft00001\nnodeType: work\nkind: feature\ndomain: acme\ntitle: "referral program"\nstage: plan\nassignee: owner\n';

  it("keeps scheduledFor and durationMinutes across a rewrite", () => {
    const item = { ...testItem, scheduledFor: "2026-11-01T09:00", durationMinutes: 30 } as WorkItem;
    const r = roots();
    commitWorkItem(r, item);
    commitWorkItem(r, item);
    const back = resolveWorkItem(r, "acme", "work-acme-Ft00001")!.item;
    expect(back.scheduledFor).toBe("2026-11-01T09:00");
    expect(back.durationMinutes).toBe(30);
  });

  it("emits exactly the keys RENDERED_KEYS lists for a fully populated item", () => {
    const full = {
      ...testItem,
      summary: "s",
      dependsOn: ["work-acme-Ft00002"],
      blocks: ["work-acme-Ft00003"],
      partOf: "work-acme-Ft00004",
      graduated: "2026-10-10",
      standing: true,
      archived: true,
      scheduledFor: "2026-11-01T09:00",
      durationMinutes: 30,
      loop: { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: null, model: { provider: "acme", id: "small-1" } },
    } as unknown as WorkItem;
    const fm = /^---\n([\s\S]*?)\n---/.exec(renderWorkItem(full, "b", 3))![1]!;
    const keys = fm
      .split("\n")
      .map((l) => /^([A-Za-z_][\w-]*):/.exec(l)?.[1])
      .filter((k): k is string => !!k);
    expect(new Set(keys)).toEqual(RENDERED_KEYS);
  });

  it("round-trips the loop block, apostrophes, newlines and backslashes included, through render and parse", () => {
    const r = roots();
    const loop = {
      repeat: "*/15 9-17 * * 1-5",
      whenBusy: "parallel",
      ifOffline: "retry",
      enabled: false,
      dropAfterMinutes: 30,
      lastRun: { at: "2026-12-24T07:00:00Z", status: "failed", summary: "it's broken\nline two \\ back" },
    };
    commitWorkItem(r, { ...testItem, loop } as unknown as WorkItem);
    expect(resolveWorkItem(r, "acme", "work-acme-Ft00001")!.item.loop).toEqual(loop);
  });

  it("keeps the loop's model pick out of the loop: line and reads it back", () => {
    const r = roots();
    const model = { provider: "acme", id: "it's-1" };
    const loop = { repeat: "0 7 * * *", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null, model };
    commitWorkItem(r, { ...testItem, loop } as unknown as WorkItem);
    const back = resolveWorkItem(r, "acme", "work-acme-Ft00001")!;
    expect(back.item.loop).toEqual(loop);
    expect(
      readFileSync(back.filePath, "utf-8")
        .split("\n")
        .find((l) => l.startsWith("loop:")),
    ).not.toContain("model");
  });

  it("fails closed when the existing file cannot be read", () => {
    const r = roots();
    commitWorkItem(r, testItem);
    const path = resolveWorkItem(r, "acme", "work-acme-Ft00001")!.filePath;
    chmodSync(path, 0o000);
    try {
      expect(() => commitWorkItem(r, testItem)).toThrow(/EACCES/);
    } finally {
      chmodSync(path, 0o644);
    }
  });

  it("carries blank lines inside a kept block and quoted key names", () => {
    const { out } = rewrite(head + 'note: |\n  a\n\n  b\n"a b": x\ncreated: 2025-12-01\n---\n\n# t\n');
    expect(out).toContain('note: |\n  a\n\n  b\n"a b": x\ncreated: 2025-12-01\n');
  });

  it("closes the frontmatter only on a line that is exactly ---", () => {
    const { out } = rewrite(head + "note: a\n----\nother: b\ncreated: 2025-12-01\n---\n\n# t\n");
    expect(out).toContain("other: b\n");
  });

  it("never prints undefined for created or updated", () => {
    const item = { ...testItem, created: undefined, updated: undefined } as unknown as WorkItem;
    const { out } = rewrite(head + "created:\n---\n\n# t\n", item);
    expect(out).not.toContain("undefined");
  });
});
