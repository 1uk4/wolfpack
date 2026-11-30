import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { entriesDir, type KbRoots } from "../shared/index.js";
import type { Section } from "../schema/knowledge.js";
import { sweep } from "./sweep.js";
import { readSections, writeSections, sectionsFile } from "./sections.js";
import type { Namer } from "./rebuild.js";
import type { Partitioner } from "./llm-split.js";
import type { EntryVector } from "./route.js";
import { BACKLOG_MAX_FAILURES, BACKLOG_FAILURE_TTL_MS } from "./sweep-backlog.js";
import { mergeVectors } from "./sweep-split.js";

const ROOT = "sec-personal-aaaaaa";
const vecFor = (id: string): number[] => {
  const n = Number(id.slice(2));
  const axis = id[0] === "a" ? 0 : id[0] === "b" ? 1 : 2;
  const v = [0, 0, 0, 0, 0, 0, 0];
  v[axis] = 1;
  v[3 + Math.floor(n / 4)] = 0.8; // blocks of four ids form a cluster inside a prefix
  return v;
};

describe("sweep settles the KB backlog by itself", () => {
  let base: string;
  let roots: KbRoots;
  let ids: string[];
  let workIds: string[];
  const engine = { call: vi.fn(), usage: { summarize: () => ({}) } } as unknown as Engine;
  let named = 0;
  const namer: Namer = async (c) => (named++, { title: c.fixedTitle ?? "Named", summary: `about ${c.fixedTitle ?? "things"}` });
  let calls: number;
  let loads: number;
  // Root: group by prefix. A child (one prefix): group by blocks of four ids, a-00..a-03 | a-04..a-07 | a-08..a-11.
  const partitioner: Partitioner = async ({ members }) => {
    calls++;
    const prefixes = new Set(members.map((m) => m.id[0]));
    const key = (id: string) => (prefixes.size > 1 ? id[0] : String(Math.floor(Number(id.slice(2)) / 4)));
    const names = [...new Set(members.map((m) => key(m.id)))].sort();
    return { categories: names.map((k) => ({ name: `Topic ${k}`, ids: members.filter((m) => key(m.id) === k).map((m) => m.id) })), doesntFit: [] };
  };
  const keepWhole: Partitioner = async () => { calls++; return { categories: [], doesntFit: [] }; };

  const seed = (prefixes: string[], each: number | number[]) => {
    ids = [];
    for (const [pi, p] of prefixes.entries()) for (let i = 0; i < (typeof each === "number" ? each : each[pi]); i++) {
      const id = `${p}-${String(i).padStart(2, "0")}`;
      ids.push(id);
      writeFileSync(join(entriesDir(roots, "personal"), `${id}.md`), `---\nid: ${id}\ndomain: personal\ntitle: ${id}\nsection: ${ROOT}\n---\nbody ${id}\n`);
    }
    writeSections(roots, [{ id: ROOT, domain: "personal", parent: null, depth: 0, label: "personal", title: "Personal", centroid: [0.5, 0.5, 0.5, 0.1, 0.1, 0.1, 0.1], memberCount: ids.length, childIds: [], summary: "s", summaryHash: "h", dirty: false, memberCountAtLastLabel: ids.length, created: "2026-10-01", updated: "2026-10-01" } as unknown as Section]);
  };
  const tick = (p: Partitioner, extra: Record<string, unknown> = {}) => {
    const loadEntryVectors = async (): Promise<EntryVector[]> => { loads++; return [...ids.map((id) => ({ entryId: id, canonicalId: id, domain: "personal", vector: vecFor(id) })), ...workIds.map((id) => ({ entryId: id, canonicalId: id, domain: "work", vector: vecFor(id) }))]; };
    return sweep({ engine, roots, loadEntryVectors, partitioner: p, namer, replaceDryRun: true, ...extra } as never);
  };
  const count = () => readSections(roots).length;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-backlog-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    mkdirSync(join(roots.opsRoot, "inbox", "w1"), { recursive: true });
    mkdirSync(entriesDir(roots, "personal"), { recursive: true });
    calls = 0;
    named = 0;
    workIds = [];
    loads = 0;
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("empty-inbox ticks split an oversized root, then its oversized children, one split per tick, until nothing is due", async () => {
    seed(["a", "b", "c"], 12); // root holds 36 direct entries
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) { await tick(partitioner, {}); seen.push(count()); }
    expect(seen).toEqual([4, 7, 10, 13]); // root -> 3 children, then one child per tick -> 3 grandchildren each
    const before = calls;
    await tick(partitioner);
    expect(count()).toBe(13);
    expect(calls).toBe(before); // nothing due: no judging
  });

  it("a 46-entry root settles over successive ticks, and one further tick changes nothing", async () => {
    seed(["a", "b", "c"], [16, 15, 15]); // 46 direct entries under the root, like the live wolfpack root
    for (let i = 0; i < 10; i++) {
      const before = calls;
      await tick(partitioner);
      if (calls === before) break; // nothing was judged: settled
    }
    expect(count()).toBe(16); // root + 3 children + 4 blocks under each child
    const snapshot = () => [sectionsFile(roots), ...readdirSync(entriesDir(roots, "personal")).map((f) => join(entriesDir(roots, "personal"), f))].map((f) => readFileSync(f, "utf8"));
    const files = snapshot();
    const judged = calls, nameCalls = named;
    await tick(partitioner);
    expect(calls).toBe(judged);
    expect(named).toBe(nameCalls);
    expect(snapshot()).toEqual(files);
  });

  it("the backlog scan covers every domain: an oversized section in a second domain is split", async () => {
    seed(["a"], 4); // personal is small: nothing due there
    const WORK = "sec-work-bbbbbb";
    mkdirSync(entriesDir(roots, "work"), { recursive: true });
    for (const p of ["a", "b", "c"]) for (let i = 0; i < 4; i++) {
      const id = `${p}-${String(i).padStart(2, "0")}`;
      workIds.push(id);
      writeFileSync(join(entriesDir(roots, "work"), `${id}.md`), `---\nid: ${id}\ndomain: work\ntitle: ${id}\nsection: ${WORK}\n---\nbody ${id}\n`);
    }
    const personalRoot = readSections(roots);
    writeSections(roots, [...personalRoot, { id: WORK, domain: "work", parent: null, depth: 0, label: "work", title: "Work", centroid: [0.5, 0.5, 0.5, 0.1, 0.1, 0.1, 0.1], memberCount: 12, childIds: [], summary: "s", summaryHash: "h", dirty: false, memberCountAtLastLabel: 12, created: "2026-10-01", updated: "2026-10-01" } as unknown as Section]);
    await tick(partitioner);
    const sections = readSections(roots);
    expect(sections.filter((s) => String(s.domain) === "work")).toHaveLength(4);
    expect(sections.filter((s) => String(s.domain) === "personal")).toHaveLength(1);
  });

  it("an idle tick on a settled KB loads no vectors and judges nothing", async () => {
    seed(["a"], 4);
    await tick(partitioner);
    await tick(partitioner);
    expect(loads).toBe(0);
    expect(calls).toBe(0);
  });

  // A judgement that throws (here: the embedder is down while the split loads vectors); a failing partitioner falls back to k-means instead.
  const down = { loadEntryVectors: async (): Promise<EntryVector[]> => { calls++; throw new Error("embedder down"); } };
  const dueNotes = (notes: string[]) => notes.filter((m) => /a rebuild is due/.test(m));

  it("a section kept whole by a verdict never triggers the rebuild-is-due alert", async () => {
    seed(["a", "b", "c"], 10); // 30 direct entries, the partitioner finds no groups
    const notes: string[] = [];
    const hook: unknown[] = [];
    for (let i = 0; i < 6; i++) await tick(keepWhole, { notify: (m: string) => notes.push(m), onSplitDue: (...a: unknown[]) => void hook.push(a) });
    expect(count()).toBe(1);
    expect(dueNotes(notes)).toHaveLength(0);
    expect(hook).toEqual([]);
  });

  it("alerts that a rebuild is due once, when a section's judgement has failed BACKLOG_MAX_FAILURES times", async () => {
    seed(["a", "b", "c"], 12);
    const notes: string[] = [];
    const hook: [string, { id: string; count: number }[]][] = [];
    const run = () => tick(partitioner, { ...down, notify: (m: string) => notes.push(m), onSplitDue: (d: string, s: { id: string; count: number }[]) => void hook.push([d, s]) });
    for (let i = 0; i < BACKLOG_MAX_FAILURES - 1; i++) await run();
    expect(dueNotes(notes)).toHaveLength(0);
    for (let i = 0; i < 3; i++) await run();
    expect(dueNotes(notes)).toHaveLength(1);
    expect(hook).toEqual([["personal", [{ id: ROOT, count: 36 }]]]);
  });

  it("a failed section is judged again once the failure has expired (transient LLM outage)", async () => {
    seed(["a", "b", "c"], 12);
    let now = 1_000_000;
    for (let i = 0; i < BACKLOG_MAX_FAILURES + 1; i++) await tick(partitioner, { ...down, now: () => now });
    const afterFailures = calls;
    await tick(partitioner, { now: () => now });
    expect(calls).toBe(afterFailures); // still skipped inside the TTL
    expect(count()).toBe(1);
    now += BACKLOG_FAILURE_TTL_MS + 1;
    await tick(partitioner, { now: () => now });
    expect(count()).toBe(4);
  });

  it("crash after the _sections.json write: the next tick does not create a second set of children", async () => {
    seed(["a", "b", "c"], 12);
    const root = readSections(roots)[0];
    const orphan = (id: string) => ({ ...root, id, parent: ROOT, depth: 1, label: id, title: id, memberCount: 0, childIds: [] }) as unknown as Section;
    writeSections(roots, [root, orphan("sec-personal-orph01"), orphan("sec-personal-orph02"), orphan("sec-personal-orph03")]);
    await tick(partitioner);
    const after = readSections(roots);
    expect(after).toHaveLength(4); // root + one set of three children, not six
    expect(after.filter((s) => s.parent === ROOT)).toHaveLength(3);
  });
});

describe("mergeVectors", () => {
  it("lists an entry once, the extra (this tick's landing) vector winning over the cached one", () => {
    const v = (entryId: string, x: number): EntryVector => ({ entryId, canonicalId: entryId, domain: "personal", vector: [x] });
    expect(mergeVectors([v("e1", 1), v("e2", 1)], [v("e2", 9), v("e3", 9)]).map((e) => [e.entryId, e.vector[0]])).toEqual([["e1", 1], ["e2", 9], ["e3", 9]]);
  });
});
