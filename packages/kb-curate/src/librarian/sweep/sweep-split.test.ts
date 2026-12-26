import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { entriesDir, type KbRoots } from "@wolfpack/kb-store/shared";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { sweep } from "./sweep.js";
import { defaultSweepWriter, type SweepWriter } from "./sweep-writer.js";
import { readSections, writeSections, foldSections, recordEntryMoves, readSectionIndex } from "@wolfpack/kb-store/store";
import { checkMembership } from "@wolfpack/kb-store/store";
import { readLedger } from "@wolfpack/kb-store/store";
import { listEntryFiles, readEntryCached } from "@wolfpack/kb-store/store";
import type { Namer } from "../rebuild/rebuild.js";
import type { Partitioner } from "../tree/llm-split.js";
import type { EntryVector } from "../tree/route.js";

const PARENT = "sec-personal-aaaaaa";
const A = (i: number) => [1, 0.01 * i, 0, 0];
const B = (i: number) => [0.01 * i, 1, 0, 0];
const C = (i: number) => [0.01 * i, 0, 1, 0];

describe("sweep splits the landing section like a rebuild", () => {
  let base: string;
  let roots: KbRoots;
  let known: Map<string, number[]>;
  let newVec: number[];
  let seq: number;
  const engine = {
    call: vi.fn(async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "classifyToSection") return schema.parse({ section: PARENT, confidence: "high" });
      return schema.parse({
        title: "New thing",
        kind: { type: "fact" },
        summary: "s",
        detail: "d",
        confidence: "high",
        facets: {},
        properties: {},
        proposedRelations: [],
      });
    }),
    usage: { summarize: () => ({}) },
  } as unknown as Engine;

  const addEntry = (id: string, vector: number[]) => {
    writeFileSync(join(entriesDir(roots, "personal"), `${id}.md`), `---\nid: ${id}\ndomain: personal\ntitle: ${id}\nsection: ${PARENT}\n---\nbody ${id}\n`);
    known.set(id, vector);
  };
  const seed = (nA: number, nB: number, nC: number) => {
    for (let i = 0; i < nA; i++) addEntry(`a-${String(i).padStart(2, "0")}`, A(i));
    for (let i = 0; i < nB; i++) addEntry(`b-${String(i).padStart(2, "0")}`, B(i));
    for (let i = 0; i < nC; i++) addEntry(`c-${String(i).padStart(2, "0")}`, C(i));
    const centroid = [0.7, 0.7, 0, 0];
    writeSections(roots, [
      {
        id: PARENT,
        domain: "personal",
        parent: null,
        depth: 0,
        label: "personal",
        title: "Personal stuff",
        centroid,
        memberCount: nA + nB,
        childIds: [],
        summary: "s",
        summaryHash: "h",
        dirty: false,
        memberCountAtLastLabel: nA + nB,
        created: "2026-10-01",
        updated: "2026-10-01",
      } as unknown as Section,
    ]);
  };
  // The partition a person would make: "a-" entries (and the freshly swept one, an A-type) vs "b-" entries.
  const byPrefix: Partitioner = async ({ members }) => ({
    categories: [
      { name: "Alpha topic", ids: members.filter((m) => !m.id.startsWith("b-") && !m.id.startsWith("c-")).map((m) => m.id) },
      { name: "Beta topic", ids: members.filter((m) => m.id.startsWith("b-")).map((m) => m.id) },
      { name: "Gamma topic", ids: members.filter((m) => m.id.startsWith("c-")).map((m) => m.id) },
    ],
    doesntFit: [],
  });
  const namer: Namer = async (c) => ({ title: c.fixedTitle ?? "Named by namer", summary: `about ${c.fixedTitle ?? "things"}` });

  const tick = async (partitioner: Partitioner, n = namer, writer?: SweepWriter) => {
    const name = `c${++seq}`;
    writeFileSync(
      join(roots.opsRoot, "inbox", "w1", `${name}-abc${seq}.md`),
      [
        "---",
        "from: w1",
        `den_topic_id: ${name}`,
        "change: create",
        `content_hash: sha256:abc${seq}`,
        "prev_hash: null",
        "domain_hint: personal",
        "submitted: 2026-10-20T01:00:00Z",
        "---",
        "",
        `Something new ${seq}`,
        "",
      ].join("\n"),
    );
    const loadEntryVectors = async (): Promise<EntryVector[]> =>
      readdirSync(entriesDir(roots, "personal"))
        .filter((f) => f.endsWith(".md"))
        .map((f) => f.slice(0, -3))
        .map((id) => ({ entryId: id, canonicalId: id, domain: "personal", vector: known.get(id) ?? newVec }));
    const r = await sweep({ engine, roots, loadEntryVectors, partitioner, namer: n, replaceDryRun: true, ...(writer ? { writer } : {}) } as never);
    // later ticks see the swept entry with the vector it was embedded with
    for (const f of readdirSync(entriesDir(roots, "personal"))) if (!known.has(f.slice(0, -3))) known.set(f.slice(0, -3), newVec);
    return r;
  };
  const sectionLine = (id: string) => readSectionIndex(roots).get(id); // membership lives in _sections.json; a split rewrites no entry file
  const personal = () => readSections(roots).filter((s) => String(s.domain) === "personal");

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-sweep-split-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    mkdirSync(join(roots.opsRoot, "inbox", "w1"), { recursive: true });
    mkdirSync(entriesDir(roots, "personal"), { recursive: true });
    known = new Map();
    newVec = A(9);
    seq = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ embedding: newVec }))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(base, { recursive: true, force: true });
  });

  it("the 11th entry creates named, persisted child sections and re-renders INDEX and digest", async () => {
    seed(4, 3, 3);
    const before = new Set(known.keys());
    await tick(byPrefix);
    const secs = personal();
    const kids = secs.filter((s) => s.parent === PARENT);
    expect(kids.map((k) => k.title).sort()).toEqual(["Alpha topic", "Beta topic", "Gamma topic"]);
    expect(kids.map((k) => k.summary).sort()).toEqual(["about Alpha topic", "about Beta topic", "about Gamma topic"]);
    const alpha = kids.find((k) => k.title === "Alpha topic")!,
      beta = kids.find((k) => k.title === "Beta topic")!;
    expect(sectionLine("a-00")).toBe(String(alpha.id));
    expect(sectionLine("b-00")).toBe(String(beta.id));
    const swept = readdirSync(entriesDir(roots, "personal"))
      .map((f) => f.slice(0, -3))
      .find((id) => !before.has(id))!;
    expect(sectionLine(swept)).toBe(String(alpha.id));
    // membership: the children list exactly the entries whose lines name them, in _sections.json and in the ledger snapshot the split journals
    const onDisk = listEntryFiles(entriesDir(roots, "personal")).map((f) => ({
      id: f.slice(0, -3),
      section: readSectionIndex(roots).get(f.slice(0, -3)) ?? "",
    }));
    expect(checkMembership(onDisk, secs)).toEqual([]);
    const ids = (s: Section, prefix: string) => (s.entryIds ?? []).filter((i) => i.startsWith(prefix));
    expect(ids(alpha, "a-")).toEqual(["a-00", "a-01", "a-02", "a-03"]);
    expect(beta.entryIds).toEqual(["b-00", "b-01", "b-02"]);
    expect(secs.find((s) => String(s.id) === PARENT)!.entryIds).toEqual([]);
    const journaled = foldSections(readLedger(roots)).filter((s) => String(s.domain) === "personal");
    expect(journaled.find((s) => String(s.id) === String(beta.id))!.entryIds).toEqual(["b-00", "b-01", "b-02"]);
    const dDir = join(roots.kbBase, "domains", "personal");
    const digest = readdirSync(dDir).find((f) => f.includes("digest"));
    expect(digest && readFileSync(join(dDir, digest), "utf8")).toContain("Alpha topic");
    expect(existsSync(join(dDir, "INDEX.md")) && readFileSync(join(dDir, "INDEX.md"), "utf8")).toContain("a-00");
  });

  it("a commit that lands just before the split's tree write keeps its entryIds", async () => {
    seed(4, 3, 3);
    let landed = false;
    const landCommit = () => {
      if (landed) return;
      landed = true;
      addEntry("z-00", A(0)); // a single-entry commit into the parent (the hub's kb-commits write): its section line, then its tree move
      recordEntryMoves(roots, [{ id: "z-00", to: PARENT }]);
    };
    const afterSplit: string[][] = []; // the parent's entryIds in the file right after each tree write of the tick
    const racing: SweepWriter = {
      ...defaultSweepWriter,
      writeSections: async (r, s) => {
        landCommit();
        await defaultSweepWriter.writeSections(r, s);
        afterSplit.push(readSections(r).find((x) => String(x.id) === PARENT)?.entryIds ?? []);
      },
      writeDomainSections: async (r, d, s, o) => {
        landCommit();
        await defaultSweepWriter.writeDomainSections(r, d, s, o);
        afterSplit.push(readSections(r).find((x) => String(x.id) === PARENT)?.entryIds ?? []);
      },
    };
    await tick(byPrefix, namer, racing);
    expect(landed).toBe(true);
    const onDisk = listEntryFiles(entriesDir(roots, "personal")).map((f) => ({
      id: f.slice(0, -3),
      section: readSectionIndex(roots).get(f.slice(0, -3)) ?? "",
    }));
    expect(onDisk.find((e) => e.id === "z-00")!.section).toBe(PARENT);
    expect(checkMembership(onDisk, readSections(roots))).toEqual([]);
    expect(afterSplit[0]).toContain("z-00"); // the split's own write kept it (the final heal would hide a loss)
  });

  it("a kept section is not re-judged until it grows by 25% or 3 entries", async () => {
    seed(4, 3, 3);
    let calls = 0;
    const noSplit: Partitioner = async () => {
      calls++;
      return { categories: [], doesntFit: [] };
    };
    await tick(noSplit); // 11 entries: judged, kept
    expect(calls).toBe(1);
    expect(personal()).toHaveLength(1);
    await tick(noSplit); // 12
    await tick(noSplit); // 13: +2 and +18%: still kept
    expect(calls).toBe(1);
    await tick(noSplit); // 14: +3
    expect(calls).toBe(2);
  });

  it("splits one section per tick: the oversized children wait for the next tick", async () => {
    seed(12, 11, 11); // both groups end above 10
    let calls = 0;
    const counting: Partitioner = (c) => {
      calls++;
      return byPrefix(c);
    };
    await tick(counting);
    expect(calls).toBe(1);
    expect(personal()).toHaveLength(4);
  });
});
