import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { performance } from "node:perf_hooks";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { EMBED } from "@wolfpack/engine";
import { runSweepTick } from "./tick.js";
import { appendLedger } from "@wolfpack/kb-store/store";
import { defaultSweepWriter } from "./sweep-writer.js";
import { noteInfraFailure, noteSweepSuccess, readBackoff } from "../state/backoff.js";
import { ev, vectorsDir, type KbRoots } from "@wolfpack/kb-store/shared";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { readSections, writeSections, sectionsFile, readSectionIndex } from "@wolfpack/kb-store/store";

const reorgCalls = vi.hoisted(() => [] as Array<{ domains?: string[]; embedder?: unknown }>);
vi.mock("../reorg/reorg.js", () => ({
  reorg: vi.fn(async (opts: { domains?: string[]; embedder?: unknown }) => {
    reorgCalls.push({ domains: opts.domains, embedder: opts.embedder });
    return { splits: 0, merges: 0, crystallized: 0, placements: 0, labelsUpdated: 0, domains: opts.domains ?? [] };
  }),
}));

const opinion = (title: string) => ({
  title,
  kind: { type: "fact" },
  summary: `${title} summary`,
  detail: `${title} detail`,
  confidence: "high",
  facets: {},
  properties: {},
  proposedRelations: [],
});

describe("runSweepTick", () => {
  let base: string;
  let roots: KbRoots;
  const inbox = () => join(roots.opsRoot, "inbox", "w1");
  const hashOf = (name: string) => Buffer.from(name).toString("hex");
  const drop = (name: string, submitted = "2026-10-10T01:00:00Z") =>
    writeFileSync(
      join(inbox(), `${name}.md`),
      `---\nfrom: w1\nden_topic_id: ${name}\nchange: create\ncontent_hash: ${hashOf(name)}\nprev_hash: null\ndomain_hint: wp\nsubmitted: ${submitted}\n---\n\n# ${name}\n\n${name} body\n`,
    );
  const queued = () =>
    readdirSync(inbox())
      .filter((f) => f.endsWith(".md"))
      .sort();

  let mode: "ok" | "junk";
  const engine = {
    call: vi.fn(async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "classifyToSection") return schema.parse({ section: "NEW", confidence: "low" });
      if (mode === "junk") throw new Error("model returned junk");
      return schema.parse(opinion("First"));
    }),
    usage: { summarize: () => ({}) },
  } as unknown as Engine;
  const createEngine = vi.fn(() => engine);
  const alerts: string[] = [];
  let reorgOn = false;
  const tick = () => runSweepTick({ roots, postSweepReorg: reorgOn, createEngine, notify: () => {}, alert: (m) => void alerts.push(m), budgetMs: 1000 });
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-tick-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    mkdirSync(inbox(), { recursive: true });
    mkdirSync(join(roots.kbBase, "domains", "wp", "entries"), { recursive: true });
    writeFileSync(join(roots.kbBase, "workspaces.json"), JSON.stringify({ workspaces: [{ name: "wp" }] })); // the declared set KbSync writes
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ embedding: [1, 0, 0] })));
    vi.stubGlobal("fetch", fetchMock);
    mode = "ok";
    reorgOn = false;
    alerts.length = 0;
    reorgCalls.length = 0;
    createEngine.mockClear();
    createEngine.mockImplementation(() => engine);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(base, { recursive: true, force: true });
  });

  it("an empty inbox is idle: no engine, no embedder, no cache or ledger", async () => {
    const t = await tick();
    expect(t.outcome).toBe("idle");
    expect(createEngine).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(vectorsDir(roots))).toBe(false);
    expect(existsSync(join(roots.denLocal, "ledger.jsonl"))).toBe(false);
  });

  /** One oversized root section (36 direct entries in three topics) and an engine that splits it. */
  const oversizedKb = () => {
    const dir = join(roots.kbBase, "domains", "wp", "entries");
    const ids: string[] = [];
    for (const p of ["a", "b", "c"])
      for (let i = 0; i < 12; i++) {
        const id = `${p}-${String(i).padStart(2, "0")}`;
        ids.push(id);
        writeFileSync(join(dir, `${id}.md`), `---\nid: ${id}\ndomain: wp\ntitle: ${id}\nsection: sec-wp-aaaaaa\n---\nbody ${id}\n`);
      }
    writeSections(roots, [
      {
        id: "sec-wp-aaaaaa",
        domain: "wp",
        parent: null,
        depth: 0,
        label: "wp",
        title: "Wp",
        centroid: [0.5, 0.5, 0.5],
        memberCount: 36,
        childIds: [],
        summary: "s",
        summaryHash: "h",
        dirty: false,
        memberCountAtLastLabel: 36,
        created: "2026-10-01",
        updated: "2026-10-01",
      } as unknown as Section,
    ]);
    const axis = (text: string) => {
      const v = [0, 0, 0];
      v["abc".indexOf(/([abc])-\d\d/.exec(text)?.[1] ?? "a")] = 1;
      return v;
    };
    const getEmbedder = vi.fn(() => ({ embed: async (text: string) => axis(text), shouldCompact: () => false, compact: () => 0 }) as never);
    const splitEngine = {
      call: vi.fn(async (step: string, schema: { parse: (v: unknown) => unknown }) => {
        if (step === "proposeSplit")
          return schema.parse({ categories: ["a", "b", "c"].map((p) => ({ name: `Topic ${p}`, ids: ids.filter((i) => i.startsWith(p)) })), doesntFit: [] });
        if (step === "sectionSummary") return schema.parse({ summary: "about things" });
        return schema.parse({ title: "Named" });
      }),
      usage: { summarize: () => ({}) },
    } as unknown as Engine;
    return { dir, ids, getEmbedder, splitEngine };
  };

  it("an empty inbox still advances the backlog when the host opts in: one split of a due oversized section per tick, nothing at all once settled", async () => {
    const { dir, ids, getEmbedder, splitEngine } = oversizedKb();
    const idle = () => runSweepTick({ roots, idleBacklog: true, createEngine: () => splitEngine, getEmbedder, notify: () => {}, budgetMs: 1000 });
    const t = await idle();
    expect(t.outcome).toBe("ran");
    expect(t.sweep.touchedDomains).toEqual(["wp"]);
    expect(readSections(roots)).toHaveLength(4); // the root plus three children
    expect(readSectionIndex(roots).get("a-00")).not.toBe("sec-wp-aaaaaa"); // moved into a child, in the tree only
    // settled: three children of 12 are not oversized... drive ticks until nothing moves, then one more changes nothing
    for (let i = 0; i < 5; i++) await idle();
    const files = () => [sectionsFile(roots), ...ids.map((id) => join(dir, `${id}.md`))].map((f) => readFileSync(f, "utf-8"));
    const before = files();
    const callsBefore = splitEngine.call.mock.calls.length;
    const again = await idle();
    expect(again.outcome).toBe("idle");
    expect(splitEngine.call.mock.calls.length).toBe(callsBefore);
    expect(files()).toEqual(before);
  });

  it("an empty inbox without the idleBacklog opt-in stays idle: a wolf-side sweep never builds an engine or splits", async () => {
    const { splitEngine, getEmbedder } = oversizedKb();
    const create = vi.fn(() => splitEngine);
    const t = await runSweepTick({ roots, createEngine: create, getEmbedder, notify: () => {}, budgetMs: 1000 });
    expect(t.outcome).toBe("idle");
    expect(create).not.toHaveBeenCalled();
    expect(getEmbedder).not.toHaveBeenCalled();
    expect(readSections(roots)).toHaveLength(1);
  });

  it("a settled idle backlog tick builds neither engine nor embedder", async () => {
    const { getEmbedder } = oversizedKb();
    writeSections(roots, []); // nothing to split
    const create = vi.fn(() => engine);
    const t = await runSweepTick({ roots, idleBacklog: true, createEngine: create, getEmbedder, notify: () => {}, budgetMs: 1000 });
    expect(t.outcome).toBe("idle");
    expect(create).not.toHaveBeenCalled();
    expect(getEmbedder).not.toHaveBeenCalled();
  });

  it("a host-opted idle tick reports overlap for one domain only; a wolf-side idle tick writes no report", async () => {
    for (const d of ["wp", "wq"]) {
      mkdirSync(join(roots.kbBase, "domains", d, "entries"), { recursive: true });
      for (let i = 0; i < 3; i++)
        writeFileSync(join(roots.kbBase, "domains", d, "entries", `${d}${i}.md`), `---\nid: ${d}${i}\ndomain: ${d}\ntitle: ${d}${i}\n---\nbody\n`);
    }
    const sec = (id: string, domain: string) =>
      ({
        id,
        domain,
        parent: null,
        depth: 0,
        label: id,
        title: id,
        centroid: [],
        memberCount: 3,
        childIds: [],
        entryIds: [0, 1, 2].map((i) => `${domain}${i}`),
        summary: "s",
        summaryHash: "h",
        dirty: false,
        memberCountAtLastLabel: 3,
        created: "2026-10-01",
        updated: "2026-10-01",
      }) as unknown as Section;
    writeSections(roots, [sec("sec-wp-aaaaaa", "wp"), sec("sec-wq-bbbbbb", "wq")]);
    const getEmbedder = () => ({ embed: async () => [1, 0, 0], shouldCompact: () => false, compact: () => 0 }) as never;
    const report = join(roots.denLocal, "sections", "_overlap-report.json");
    await runSweepTick({ roots, createEngine, getEmbedder, notify: () => {}, budgetMs: 1000 });
    expect(existsSync(report)).toBe(false);
    await runSweepTick({ roots, idleBacklog: true, createEngine, getEmbedder, notify: () => {}, budgetMs: 1000 });
    expect(Object.keys(JSON.parse(readFileSync(report, "utf-8")).domains)).toEqual(["wp"]);
  });

  /** Four idle backlog ticks on the oversized KB whose writer throws `err` when the new tree is written; the backoff is cleared between ticks so each one really runs. */
  const failingIdleTicks = async (err: Error) => {
    const { splitEngine, getEmbedder } = oversizedKb();
    const writer = {
      ...defaultSweepWriter,
      writeDomainSections: async () => {
        throw err;
      },
    };
    const due: string[] = [];
    const outcomes: string[] = [];
    let backoffs = 0;
    for (let i = 0; i < 4; i++) {
      const t = await runSweepTick({
        roots,
        idleBacklog: true,
        writer,
        createEngine: () => splitEngine,
        getEmbedder,
        onSplitDue: (d) => void due.push(d),
        notify: () => {},
        alert: () => {},
        budgetMs: 1000,
      });
      outcomes.push(t.outcome);
      if (readBackoff(roots)) {
        backoffs++;
        await noteSweepSuccess(roots);
      }
    }
    return { due, outcomes, backoffs };
  };

  it("an infra error while the idle backlog splits backs off and never counts toward the split-due alert", async () => {
    const r = await failingIdleTicks(Object.assign(new Error("LLM unreachable"), { errorClass: "infra" }));
    expect(r.outcomes).toEqual(["backoff", "backoff", "backoff", "backoff"]);
    expect(r.backoffs).toBe(4);
    expect(r.due).toEqual([]);
  });

  it("an embedder outage while the idle backlog loads its inputs backs off instead of idling", async () => {
    const { splitEngine } = oversizedKb();
    const getEmbedder = () =>
      ({
        embed: async () => {
          throw Object.assign(new Error("embedder down"), { errorClass: "infra" });
        },
        shouldCompact: () => false,
        compact: () => 0,
      }) as never;
    const t = await runSweepTick({ roots, idleBacklog: true, createEngine: () => splitEngine, getEmbedder, notify: () => {}, alert: () => {}, budgetMs: 1000 });
    expect(t.outcome).toBe("backoff");
    expect(readBackoff(roots)?.consecutive).toBe(1);
  });

  it("a section's own split failure on idle ticks still counts toward the split-due alert", async () => {
    const r = await failingIdleTicks(new Error("model returned junk"));
    expect(r.backoffs).toBe(0);
    expect(r.due).toEqual(["wp"]);
  });

  it("a wolf without workspaces.json skips the tick (logged, nothing consumed), never fails open", async () => {
    drop("a");
    rmSync(join(roots.kbBase, "workspaces.json"));
    const msgs: string[] = [];
    const t = await runSweepTick({ roots, createEngine, notify: (m) => void msgs.push(m), alert: () => {}, budgetMs: 1000 });
    expect(t.outcome).toBe("backoff");
    expect(t.sweep.paused).toMatch(/workspaces\.json/);
    expect(msgs).toEqual(["sweep disabled until workspaces.json exists (written by KB sync from the hub's /v1/workspaces)"]);
    expect(createEngine).not.toHaveBeenCalled();
    expect(queued()).toEqual(["a.md"]);
    await runSweepTick({ roots, createEngine, notify: (m) => void msgs.push(m), alert: () => {}, budgetMs: 1000 });
    expect(msgs).toHaveLength(1); // one line per process, not one per tick
  });

  it("skips the tick inside a backoff window without building an engine", async () => {
    drop("a");
    await noteInfraFailure(roots, new Error("Overloaded"));
    const t = await tick();
    expect(t.outcome).toBe("backoff");
    expect(t.sweep.paused).toMatch(/backing off/);
    expect(createEngine).not.toHaveBeenCalled();
    expect(queued()).toEqual(["a.md"]);
  });

  it("retires an already-seen duplicate without loading vectors", async () => {
    drop("dup");
    appendLedger(roots, [ev.contribution({ from: "w1", denTopicId: "dup", hash: hashOf("dup"), prevHash: null, domainHint: "wp" })]);
    const t = await tick();
    expect(t.outcome).toBe("ran");
    expect(t.sweep.processed).toBe(0);
    expect(queued()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(vectorsDir(roots))).toBe(false);
    expect(reorgCalls).toEqual([]);
  });

  it("does not reorg by default: the sweep only places the new entry", async () => {
    drop("a");
    const t = await tick();
    expect(t.sweep).toMatchObject({ processed: 1, created: 1 });
    expect(reorgCalls).toEqual([]);
    expect(t.reorg).toBeUndefined();
    expect(readdirSync(join(roots.kbBase, "domains", "wp", "entries")).length).toBe(1);
  });

  it("WOLFPACK_KB_POST_SWEEP_REORG=1 enables the reorg when the option is unset", async () => {
    vi.stubEnv("WOLFPACK_KB_POST_SWEEP_REORG", "1");
    try {
      drop("a");
      const t = await runSweepTick({ roots, createEngine, notify: () => {}, budgetMs: 1000 });
      expect(reorgCalls).toHaveLength(1);
      expect(t.reorg).toBeDefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sweeps one item (oldest first) with one engine, then (reorg on) reorgs only the touched domains with the tick's embedder", async () => {
    drop("newer", "2026-10-10T02:00:00Z");
    drop("older", "2026-10-10T01:00:00Z");
    reorgOn = true;
    const t = await tick();
    expect(t.sweep).toMatchObject({ processed: 1, created: 1, remaining: 1, touchedDomains: ["wp"] });
    expect(queued()).toEqual(["newer.md"]);
    expect(createEngine).toHaveBeenCalledTimes(1);
    expect(reorgCalls).toHaveLength(1);
    expect(reorgCalls[0].domains).toEqual(["wp"]);
    expect(reorgCalls[0].embedder).toBeDefined();
    expect(t.reorg).toBeDefined();
  });

  it("a working tick runs the overlap step after the item: the swept domain lands in the den-local report", async () => {
    drop("only");
    const t = await tick();
    expect(t.outcome).toBe("ran");
    const report = join(roots.denLocal, "sections", "_overlap-report.json");
    expect(Object.keys(JSON.parse(readFileSync(report, "utf-8")).domains)).toEqual(["wp"]);
  });

  it("an overlap step that fails leaves the tick outcome unchanged and only logs", async () => {
    drop("only");
    mkdirSync(join(roots.denLocal, "sections", "_overlap-report.json"), { recursive: true }); // the report path is a directory: the write fails
    const lines: string[] = [];
    const t = await runSweepTick({ roots, createEngine, notify: (m) => void lines.push(m), alert: () => {}, budgetMs: 1000 });
    expect(t.outcome).toBe("ran");
    expect(t.sweep).toMatchObject({ processed: 1, created: 1 });
    expect(lines.some((l) => l.startsWith("overlap:"))).toBe(true);
  });

  it("skips the overlap report while contributions are still queued", async () => {
    drop("a");
    drop("b");
    mkdirSync(join(roots.denLocal, "sections", "_overlap-report.json"), { recursive: true }); // would make the overlap step fail loudly if it ran
    const lines: string[] = [];
    const t = await runSweepTick({ roots, createEngine, notify: (m) => void lines.push(m), alert: () => {}, budgetMs: 1000, maxItems: 1 } as never);
    expect(t.sweep.remaining).toBeGreaterThan(0);
    expect(lines.some((l) => l.startsWith("overlap:"))).toBe(false);
  });

  it("logs exactly one timings line per working tick", async () => {
    drop("a");
    const msgs: string[] = [];
    await runSweepTick({ roots, postSweepReorg: false, createEngine, notify: (m) => void msgs.push(m), alert: () => {}, budgetMs: 1000 });
    const lines = msgs.filter((m) => m.startsWith("tick timings:"));
    expect(lines).toHaveLength(1);
  });

  it("keeps the event loop responsive while a large KB is scanned: no long gap between loop turns", async () => {
    const dir = join(roots.kbBase, "domains", "wp", "entries");
    const body = "Lorem ipsum dolor sit amet. ".repeat(2000);
    for (let i = 0; i < 400; i++)
      writeFileSync(join(dir, `kb-wp-${i}.md`), `---\nid: kb-wp-${i}\ntitle: Entry ${i}\ndomain: wp\n---\n# Entry ${i}\n\nLede ${i}.\n\n${body}\n`);
    drop("a");
    let last = performance.now();
    let maxGap = 0;
    let running = true;
    const spin = () => {
      if (!running) return;
      const t = performance.now();
      maxGap = Math.max(maxGap, t - last);
      last = t;
      setImmediate(spin);
    };
    setImmediate(spin);
    const t0 = performance.now();
    await tick();
    const total = performance.now() - t0;
    running = false;
    // Reading 400 entries synchronously would be one gap as long as the whole scan; yielding keeps the longest gap well under the tick (about a third of it here).
    maxGap = Math.max(maxGap, performance.now() - last); // the stretch after the last turn counts too
    expect(maxGap).toBeLessThan(total / 2);
  });

  it("does not reorg when the item was not committed", async () => {
    drop("a");
    mode = "junk";
    const t = await tick();
    expect(t.sweep).toMatchObject({ created: 0, merged: 0, errors: 1 });
    expect(reorgCalls).toEqual([]);
  });

  it("compacts a bloated cache without a reorg", async () => {
    const dir = vectorsDir(roots);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ model: EMBED.model, dim: 3, updated: "x" }));
    const lines = Array.from({ length: 200 }, (_, i) => JSON.stringify({ hash: `sha256:gone${i}`, vec: [0, 1, 0] })).join("\n") + "\n";
    writeFileSync(join(dir, "cache.jsonl"), lines);
    drop("a");
    await tick();
    expect(reorgCalls).toEqual([]);
    expect(readFileSync(join(dir, "cache.jsonl"), "utf-8")).not.toContain("sha256:gone0");
  });

  it("finishes an interrupted rebuild (journal left behind) before anything else, even with an empty inbox", async () => {
    const final = join(roots.kbBase, "domains", "wp", "entries", "a.md");
    writeFileSync(final, "---\ndomain: wp\nsection: old\n---\n");
    mkdirSync(roots.denLocal, { recursive: true });
    writeFileSync(
      join(roots.denLocal, ".rebuild-journal.json"),
      JSON.stringify({ version: 3, domain: "wp", at: "x", entries: [{ path: final, section: "sec-wp-new" }], renames: [] }),
    );
    const t = await tick();
    expect(t.outcome).toBe("idle");
    expect(readFileSync(final, "utf-8")).toContain("section: sec-wp-new");
    expect(existsSync(join(roots.denLocal, ".rebuild-journal.json"))).toBe(false);
  });

  const badJournal = () => {
    const tmp = join(roots.denLocal, "stale.tmp");
    mkdirSync(roots.denLocal, { recursive: true });
    writeFileSync(tmp, "x");
    // renaming into a directory that does not exist throws ENOENT on every attempt
    writeFileSync(
      join(roots.denLocal, ".rebuild-journal.json"),
      JSON.stringify({ version: 3, domain: "wp", at: "x", entries: [], renames: [{ tmp, final: join(base, "no", "such", "dir", "f") }] }),
    );
  };

  it("while a journal is present and recovery fails the run is SKIPPED (paused), counted once per run, and quarantined after 3 runs", async () => {
    badJournal();
    drop("a");
    const notes: string[] = [];
    const run = () => runSweepTick({ roots, createEngine, notify: (m) => notes.push(m), budgetMs: 1000 });
    for (let i = 1; i <= 2; i++) {
      const t = await run();
      expect(t.outcome).toBe("backoff");
      expect(t.sweep.paused).toMatch(new RegExp(`\\(${i}/3\\)`));
      expect(t.sweep.processed).toBe(0);
      expect(t.sweep.remaining).toBe(1); // the item waits; nothing was placed
      expect(queued()).toEqual(["a.md"]);
      expect(createEngine).not.toHaveBeenCalled();
      expect(existsSync(join(roots.denLocal, ".rebuild-journal.json"))).toBe(true);
      expect(notes.at(-1)).toMatch(new RegExp(`failed \\(${i}/3\\).*skipped`));
    }
    // a 3rd failed run with a YOUNG journal is skipped but not quarantined (it waits for the journal to be 10 minutes old)
    const young = await run();
    expect(young.outcome).toBe("backoff");
    expect(existsSync(join(roots.denLocal, ".rebuild-journal.json"))).toBe(true);
    expect(young.sweep.paused).toMatch(/\(3\/3\)/);
    expect(notes.at(-1)).toMatch(/10 minutes old/);
    const old = new Date(Date.now() - 11 * 60_000);
    utimesSync(join(roots.denLocal, ".rebuild-journal.json"), old, old);
    // the next failed run quarantines the journal and is itself skipped
    const third = await run();
    expect(third.outcome).toBe("backoff");
    expect(third.sweep.paused).toMatch(/quarantined/);
    expect(existsSync(join(roots.denLocal, ".rebuild-journal.json"))).toBe(false);
    expect(existsSync(join(roots.denLocal, ".rebuild-journal.bad"))).toBe(true);
    expect(third.sweep.journalBad).toMatch(/quarantined rebuild journal/);
    expect(queued()).toEqual(["a.md"]);
    // the next run proceeds, and keeps reporting the .bad file until an operator removes it
    const next = await run();
    expect(next.outcome).toBe("ran");
    expect(next.sweep).toMatchObject({ processed: 1, created: 1 });
    expect(next.sweep.journalBad).toMatch(/\.rebuild-journal\.bad/);
    rmSync(join(roots.denLocal, ".rebuild-journal.bad"));
    drop("b");
    expect((await run()).sweep.journalBad).toBeUndefined();
  });

  it("sweep() entered directly (no tick) also skips while recovery fails, and counts one attempt per call", async () => {
    badJournal();
    drop("a");
    const { sweep } = await import("./sweep.js");
    const notes: string[] = [];
    const r = await sweep({
      engine: { call: vi.fn(), usage: { summarize: () => ({}) } } as unknown as Engine,
      roots,
      loadEntryVectors: async () => [],
      notify: (m) => notes.push(m),
    });
    expect(r.paused).toMatch(/\(1\/3\)/);
    expect(r.processed).toBe(0);
    expect(queued()).toEqual(["a.md"]);
    expect(readFileSync(join(roots.denLocal, ".rebuild-recover-failures"), "utf-8")).toBe("1");
  });

  it("an unreadable journal is quarantined at once and the run is skipped with the .bad note", async () => {
    mkdirSync(roots.denLocal, { recursive: true });
    writeFileSync(join(roots.denLocal, ".rebuild-journal.json"), "{ not json");
    drop("a");
    const t = await tick();
    expect(t.outcome).toBe("backoff");
    expect(t.sweep.journalBad).toBeDefined();
    expect(existsSync(join(roots.denLocal, ".rebuild-journal.bad"))).toBe(true);
    expect(queued()).toEqual(["a.md"]);
  });

  it("an infra error outside sweep (engine setup) enters backoff, alerts once, and keeps the item", async () => {
    drop("a");
    createEngine.mockImplementation(() => {
      throw Object.assign(new Error("Overloaded"), { status: 529 });
    });
    const t = await tick();
    expect(t.outcome).toBe("backoff");
    expect(t.sweep.paused).toMatch(/Overloaded/);
    expect(readBackoff(roots)).toMatchObject({ consecutive: 1 });
    expect(alerts).toEqual(["sweep paused: Overloaded, retrying with backoff"]);
    expect(queued()).toEqual(["a.md"]);

    // The next tick is inside the window: skipped before the engine is built.
    createEngine.mockClear();
    expect((await tick()).outcome).toBe("backoff");
    expect(createEngine).not.toHaveBeenCalled();
  });

  it("a non-infra error outside sweep is thrown and sets no backoff", async () => {
    drop("a");
    createEngine.mockImplementation(() => {
      throw new Error("models.json is missing");
    });
    await expect(tick()).rejects.toThrow(/models.json is missing/);
    expect(readBackoff(roots)).toBeNull();
  });

  it("an over-budget sweep is aborted but the tick settles only once the sweep really ended; the item stays queued and uncommitted", async () => {
    drop("a");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = {
      ...engine,
      call: async (...a: [string, { parse: (v: unknown) => unknown }]) => {
        await gate;
        return (engine as any).call(...a);
      },
    } as unknown as Engine;
    let settled = false;
    const p = runSweepTick({ roots, createEngine: () => slow, notify: () => {}, alert: () => {}, budgetMs: 1000, outerBudgetMs: 40 });
    const outcome = p
      .then(
        () => "ok",
        (e: Error) => e.name,
      )
      .finally(() => {
        settled = true;
      });
    await new Promise((r) => setTimeout(r, 150));
    expect(settled).toBe(false); // budget passed, sweep still alive: the tick has not returned
    release();
    expect(await outcome).toBe("BudgetExceeded");
    expect(queued()).toEqual(["a.md"]);
    expect(readdirSync(join(roots.kbBase, "domains", "wp", "entries"))).toEqual([]);
  });

  it("an abort that lands before the next item starts leaves it queued and uncommitted", async () => {
    drop("a");
    writeFileSync(join(roots.kbBase, "domains", "wp", "entries", "kb-wp-0.md"), "---\nid: kb-wp-0\ntitle: Old\ndomain: wp\n---\n# Old\n\nLede.\n"); // forces an embed call while the vectors load
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    fetchMock.mockImplementation(async () => {
      await gate;
      return new Response(JSON.stringify({ embedding: [1, 0, 0] }));
    });
    const engineCalls = (engine.call as ReturnType<typeof vi.fn>).mock.calls.length;
    const p = runSweepTick({ roots, createEngine, notify: () => {}, alert: () => {}, budgetMs: 1000, outerBudgetMs: 40 });
    const outcome = p.then(
      () => "ok",
      (e: Error) => e.name,
    );
    await new Promise((r) => setTimeout(r, 150)); // the budget ended while the vectors were still loading
    release();
    expect(await outcome).toBe("BudgetExceeded");
    expect((engine.call as ReturnType<typeof vi.fn>).mock.calls.length).toBe(engineCalls); // the item never started
    expect(queued()).toEqual(["a.md"]);
    expect(readdirSync(join(roots.kbBase, "domains", "wp", "entries"))).toEqual(["kb-wp-0.md"]);
  });

  describe("a sweep that ignores its abort", () => {
    afterEach(() => vi.useRealTimers());
    const stuckEngine = () => {
      let release!: () => void;
      let markReached!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const reached = new Promise<void>((r) => (markReached = r)); // the sweep is inside the stuck engine call
      return {
        release,
        reached,
        engine: {
          ...engine,
          call: async (...a: [string, { parse: (v: unknown) => unknown }]) => {
            markReached();
            await gate;
            return (engine as any).call(...a);
          },
        } as unknown as Engine,
      };
    };

    it("stops waiting after the grace plus the cap: SweepStuck, marker set until the sweep ends, alert repeats then stops", async () => {
      drop("a");
      vi.useFakeTimers();
      const s = stuckEngine();
      const marks: boolean[] = [];
      const p = runSweepTick({
        roots,
        createEngine: () => s.engine,
        notify: () => {},
        alert: (m) => void alerts.push(m),
        budgetMs: 100_000,
        outerBudgetMs: 1000,
        abortGraceMs: 1000,
        abortRepeatMs: 2000,
        abortCapMs: 5000,
        onSweepStuck: (v) => void marks.push(v),
      });
      const outcome = p.then(
        () => "ok",
        (e: Error) => e.name,
      );
      await s.reached; // real file I/O (async ledger read) must finish before the clock moves
      await vi.advanceTimersByTimeAsync(1000); // budget spent: aborted
      expect(marks).toEqual([true]);
      await vi.advanceTimersByTimeAsync(1000); // grace over: first alert
      expect(alerts.filter((m) => /still running/.test(m))).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(alerts.filter((m) => /still running/.test(m))).toHaveLength(2); // repeated
      await vi.advanceTimersByTimeAsync(4000); // cap (grace + 5 s after the abort) reached
      expect(await outcome).toBe("SweepStuck");
      expect(marks).toEqual([true]); // the sweep is still alive: the marker stays
      s.release();
      await vi.advanceTimersByTimeAsync(10);
      expect(marks).toEqual([true, false]); // it settled: cleared
      const n = alerts.filter((m) => /still running/.test(m)).length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(alerts.filter((m) => /still running/.test(m))).toHaveLength(n); // no more alerts
    });
  });

  it("compacts the vector cache (reorg on), dropping vectors of entries that no longer exist", async () => {
    const dir = vectorsDir(roots);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ model: EMBED.model, dim: 3, updated: "x" }));
    writeFileSync(join(dir, "cache.jsonl"), JSON.stringify({ hash: "sha256:gone", vec: [0, 1, 0] }) + "\n");
    drop("a");
    reorgOn = true;
    await tick();
    expect(reorgCalls).toHaveLength(1);
    expect(readFileSync(join(dir, "cache.jsonl"), "utf-8")).not.toContain("sha256:gone");
  });
});
