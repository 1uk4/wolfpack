import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  writeSectionsMerged,
  membershipOf,
  readSections,
  writeSections,
  recordEntryMoves,
  readSectionIndex,
  foldSections,
  sectionsFile,
} from "@wolfpack/kb-store/store";
import { checkMembership } from "@wolfpack/kb-store/store";
import { retireEntries } from "../reorg/retire.js";
import { sweep } from "../sweep/sweep.js";
import { repairAncestorsAfterSweep } from "../sweep/sweep-ancestors.js";
import { defaultSweepWriter } from "../sweep/sweep-writer.js";
import { writeIntent, intentDigest } from "@wolfpack/kb-store/store";
import { ev, contentHash, type KbRoots } from "@wolfpack/kb-store/shared";
import { entriesDir } from "@wolfpack/kb-store/shared";
import { listEntryFiles, readEntryCached } from "@wolfpack/kb-store/store";

let testRoot: string;
let roots: KbRoots;
const mk = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    domain: "fit",
    parent: null,
    depth: 0,
    label: id,
    title: id,
    centroid: [],
    memberCount: 0,
    childIds: [],
    summary: "s",
    summaryHash: "",
    dirty: false,
    memberCountAtLastLabel: 0,
    created: "2026-11-01",
    updated: "2026-11-01",
    ...extra,
  }) as never;
const entryFile = (id: string, section: string) =>
  writeFileSync(join(entriesDir(roots, "fit"), `${id}.md`), `---\nid: ${id}\ntitle: ${id}\ndomain: fit\nsummary: s\nsection: ${section}\n---\nbody`);

/** Every entry on disk as {id, section line}: the ground truth the entryIds must agree with. */
function diskEntries() {
  const dir = entriesDir(roots, "fit");
  return listEntryFiles(dir).map((f) => ({ id: f.slice(0, -3), section: String(readEntryCached(join(dir, f))!.fields.section ?? "") }));
}

beforeEach(() => {
  testRoot = join(tmpdir(), `kb-member-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  roots = { kbBase: join(testRoot, "base"), opsRoot: join(testRoot, "ops"), denLocal: join(testRoot, "den") };
  mkdirSync(entriesDir(roots, "fit"), { recursive: true });
  mkdirSync(join(roots.denLocal, "sections"), { recursive: true });
});
afterEach(() => rmSync(testRoot, { recursive: true, force: true }));

describe("readSectionIndex", () => {
  it("repeated calls on an unchanged snapshot neither re-read nor clone the tree", () => {
    writeSections(roots, [mk("s1", { entryIds: ["a", "b"] })]);
    const first = readSectionIndex(roots);
    const spy = vi.spyOn(globalThis, "structuredClone");
    try {
      for (let i = 0; i < 50; i++) expect(readSectionIndex(roots)).toBe(first);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(first.get("b")).toBe("s1");
  });
});

describe("the tick's final tree write", () => {
  it("keeps an entry a racing commit listed after the tick read the tree, and applies only the tick's own moves", () => {
    entryFile("a", "");
    entryFile("b", "");
    entryFile("racer", "");
    writeSections(roots, [mk("s1", { entryIds: ["a"] }), mk("s2", { entryIds: ["b"] })]);
    const stale = readSections(roots); // what the tick holds in memory
    recordEntryMoves(roots, [
      { id: "racer", to: "s1" },
      { id: "b", to: "s1" },
    ]); // a commit lands during the tick
    writeSectionsMerged(roots, stale, new Set(["fit"]), [{ id: "a", to: "s2" }]); // the tick's own move
    const got = Object.fromEntries(readSections(roots).map((s) => [String(s.id), s.entryIds]));
    expect(got).toEqual({ s1: ["b", "racer"], s2: ["a"] });
  });
});

describe("checkMembership", () => {
  it("lists every kind of disagreement between section lines and entryIds", () => {
    const entries = [
      { id: "a", section: "s1" },
      { id: "b", section: "s1" },
      { id: "c", section: "s1" },
      { id: "d", section: "s2" },
    ];
    const sections = [
      { id: "s1", entryIds: ["a", "c", "ghost"] },
      { id: "s2", entryIds: ["c", "b"] },
    ];
    expect(checkMembership(entries, sections)).toEqual([
      { kind: "wrong-section", entryId: "b", section: "s1", listedIn: "s2" },
      { kind: "duplicate", entryId: "c", sections: ["s1", "s2"] },
      { kind: "missing", entryId: "d", section: "s2" },
      { kind: "dangling", entryId: "ghost", section: "s1" },
    ]);
    expect(checkMembership([{ id: "a", section: "s1" }], [{ id: "s1", entryIds: ["a"] }])).toEqual([]);
  });
});

describe("_sections.json entryIds", () => {
  it("reads a file with and without entryIds, as a bare array, and indexes entry -> section", () => {
    writeSections(roots, [mk("s1", { entryIds: ["a", "b"] }), mk("s2")]);
    expect(Array.isArray(JSON.parse(readFileSync(sectionsFile(roots), "utf-8")))).toBe(true);
    expect(readSections(roots).map((s) => s.entryIds)).toEqual([["a", "b"], undefined]);
    expect([...readSectionIndex(roots)]).toEqual([
      ["a", "s1"],
      ["b", "s1"],
    ]);
    writeSections(roots, [mk("s1", { entryIds: ["z"] })]); // a rewrite refreshes the cached index
    expect([...readSectionIndex(roots)]).toEqual([["z", "s1"]]);
  });

  it("a fold of the ledger reproduces membership: a placement moves the entry, a rebuild snapshot carries it", () => {
    const base = [
      ev.sectionCreated({ sectionId: "s1", domain: "fit", parent: null, label: "one" }),
      ev.sectionCreated({ sectionId: "s2", domain: "fit", parent: null, label: "two" }),
      ev.entryPlaced({ entryId: "a", sectionId: "s1", basis: "routed", fit: 0.9 }),
      ev.entryPlaced({ entryId: "b", sectionId: "s1", basis: "routed", fit: 0.9 }),
      ev.entryPlaced({ entryId: "a", sectionId: "s2", basis: "routed", fit: 0.9 }),
    ];
    expect(foldSections(base).map((s) => [s.id, s.entryIds])).toEqual([
      ["s1", ["b"]],
      ["s2", ["a"]],
    ]);
    const snap = [{ ...mk("s3", { entryIds: ["a", "b"] }), centroid: undefined }] as unknown as Array<Record<string, unknown>>;
    expect(foldSections([...base, ev.sectionsReplaced("fit", snap)]).map((s) => [s.id, s.entryIds])).toEqual([["s3", ["a", "b"]]]);
  });
});

describe("tree writers keep entryIds equal to the section lines", () => {
  it("retire removes the entry from its section's entryIds", () => {
    entryFile("kb-fit-aaaaaaa", "s1");
    entryFile("kb-fit-bbbbbbb", "s1");
    writeSections(roots, [mk("s1", { entryIds: ["kb-fit-aaaaaaa", "kb-fit-bbbbbbb"] })]);
    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "dup" });
    expect(readSections(roots)[0]!.entryIds).toEqual(["kb-fit-bbbbbbb"]);
    expect(checkMembership(diskEntries(), readSections(roots))).toEqual([]);
  });
});

/** Every entry file is listed exactly once, under a section of the tree, and nothing listed lacks a file. The section line is not consulted: a repair never rewrites it. */
const onceListed = (tree: ReturnType<typeof readSections>) => {
  const at = new Map<string, string>();
  for (const s of tree) for (const id of s.entryIds ?? []) if (!at.has(id)) at.set(id, String(s.id));
  return checkMembership(
    diskEntries().map((e) => ({ ...e, section: at.get(e.id) ?? e.section })),
    tree,
  );
};

describe("ancestor repair never lists an entry under a section its line does not name", () => {
  it("every tree write of a repair lists every entry on disk exactly once (the repair moves entries in the tree only)", async () => {
    // 3 topics x 5 entries under s2 (depth 2), 3 in its leaf; the parent was judged at 12, now holds 18: a re-judgement splits it
    const vec = new Map<string, number[]>();
    const jitter = (i: number) => (((i * 7919) % 13) / 13) * 0.1;
    const ids: string[] = [];
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 5; k++) {
        const id = `e${c}-${k}`;
        ids.push(id);
        const v = Array.from({ length: 24 }, (_, d) => (d === 0 ? 3 : 0) + (d === c + 1 ? 1.6 : 0) + jitter(c * 5 + k + d));
        vec.set(id, v);
        entryFile(id, "s2");
      }
    for (const id of ["l0", "l1", "l2"]) {
      entryFile(id, "leaf");
      vec.set(id, vec.get("e0-0")!);
    }
    const secs = [
      mk("s0", { childIds: ["s1"], entryIds: [] }),
      mk("s1", { parent: "s0", depth: 1, childIds: ["s2"], entryIds: [] }),
      mk("s2", { parent: "s1", depth: 2, childIds: ["leaf"], entryIds: [...ids].sort() }),
      mk("leaf", { parent: "s2", depth: 3, entryIds: ["l0", "l1", "l2"] }),
    ];
    writeSections(roots, secs);
    writeFileSync(join(roots.denLocal, "sections", "_ancestor-judged.json"), JSON.stringify({ s2: 12 }));
    const engine = {
      call: async (step: string, schema: { parse: (v: unknown) => unknown }) => {
        if (step !== "proposeSplit") throw new Error(`unexpected step ${step}`);
        return schema.parse({ categories: [0, 1, 2].map((c) => ({ name: `Topic ${c}`, ids: ids.filter((i) => i.startsWith(`e${c}-`)) })), doesntFit: [] });
      },
      usage: { summarize: () => ({}) },
    } as never;
    const seen: Array<ReturnType<typeof checkMembership>> = [];
    const writer = {
      ...defaultSweepWriter,
      writeDomainSections: async (r: KbRoots, d: string, s: never[], o: never) => {
        await defaultSweepWriter.writeDomainSections(r, d, s, o);
        seen.push(onceListed(readSections(r)));
      },
    };
    const out = await repairAncestorsAfterSweep({
      roots,
      engine,
      writer,
      sections: readSections(roots),
      placed: new Map([["fit", new Set(["leaf"])]]),
      grouped: new Set(),
      loadEntryVectors: async () => [...vec].map(([entryId, vector]) => ({ entryId, canonicalId: entryId, domain: "fit", vector })),
    } as never);
    expect(out.length).toBeGreaterThan(4); // the repair created sections
    expect(seen.length).toBeGreaterThanOrEqual(2); // the tree before the entries, the membership after them
    expect(seen).toEqual(seen.map(() => []));
    expect(onceListed(readSections(roots))).toEqual([]);
  });
});

describe("the sweep heals entryIds from the section lines", () => {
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
        facets: { subsystem: "core", surface: "api", layer: "service", lifecycle: "stable" },
        properties: {},
        proposedRelations: [],
      });
    },
    usage: { summarize: () => ({}) },
  } as never;
  const put = (topic: string) => {
    mkdirSync(join(roots.opsRoot, "inbox", "w1"), { recursive: true });
    mkdirSync(join(roots.opsRoot, "ledger"), { recursive: true });
    const body = `# ${topic}\n\nbody of ${topic}`;
    const hash = contentHash(body);
    writeFileSync(
      join(roots.opsRoot, "inbox", "w1", `${topic}-${hash.slice(0, 10)}.md`),
      `---\nfrom: w1\nden_topic_id: ${topic}\ncontent_hash: ${hash}\nprev_hash: null\ndomain_hint: sj\nsummary: "About ${topic}"\nsubmitted: 2026-10-01 12:00\n---\n\n${body}\n`,
    );
  };
  const tick = (extra: object = {}) =>
    sweep({ engine, roots, getEmbedder: () => ({ embed: async () => [1, 0, 0] }), loadEntryVectors: async () => [], ...extra } as never);
  const sjEntries = () => [...membershipOf(roots, "sj").map].map(([id, section]) => ({ id, section })); // no section: lines: _sections.json is the membership

  it("a tick that dies before its final tree write loses no membership: the entry was listed with its file", async () => {
    put("alpha");
    await tick();
    expect(checkMembership(sjEntries(), readSections(roots))).toEqual([]);
    put("beta");
    // the entry lands listed (commitEntry records it with the file); the tick's final tree write dies
    await tick({
      writer: {
        ...defaultSweepWriter,
        writeSectionsMerged: () => {
          throw new Error("killed");
        },
      },
    });
    expect(sjEntries()).toHaveLength(2);
    expect(checkMembership(sjEntries(), readSections(roots))).toEqual([]);
    put("gamma");
    await tick();
    expect(sjEntries()).toHaveLength(3);
    expect(checkMembership(sjEntries(), readSections(roots))).toEqual([]);
  });

  it("a tick that touches no domain still persists what the tick-start reconcile healed", async () => {
    entryFile("kb-fit-aaaaaaa", "s1");
    writeSections(roots, [mk("s1", { entryIds: [] })]);
    put("alpha");
    await tick({
      writer: {
        ...defaultSweepWriter,
        commitEntry: () => {
          throw new Error("item fails");
        },
      },
    }); // the item errors: no domain touched
    expect(readSections(roots)[0]!.entryIds).toEqual(["kb-fit-aaaaaaa"]);
  });

  it("a concurrent commit's membership change landing just before the tick's final write survives it", async () => {
    entryFile("kb-fit-aaaaaaa", "s1");
    entryFile("kb-fit-bbbbbbb", "s1");
    writeSections(roots, [mk("s1", { entryIds: ["kb-fit-aaaaaaa", "kb-fit-bbbbbbb"] })]);
    put("alpha");
    // the hub's lock would let a kb-commits write in right here: just before the tick's tree write, in the untouched domain "fit"
    let landed = false;
    const commit = () => {
      if (landed) return;
      landed = true;
      entryFile("kb-fit-ccccccc", "s1");
      recordEntryMoves(roots, [{ id: "kb-fit-ccccccc", to: "s1" }]);
    };
    await tick({
      writer: {
        ...defaultSweepWriter,
        writeSections: (r: KbRoots, s: never[]) => {
          commit();
          return defaultSweepWriter.writeSections(r, s);
        },
        writeSectionsMerged: (r: KbRoots, s: never[], t: Set<string>) => {
          commit();
          return (defaultSweepWriter as any).writeSectionsMerged(r, s, t);
        },
      },
    });
    expect(landed).toBe(true);
    expect(readSections(roots).find((s) => String(s.id) === "s1")!.entryIds).toEqual(["kb-fit-aaaaaaa", "kb-fit-bbbbbbb", "kb-fit-ccccccc"]);
  });

  it("a commit landing between the intent replay's tree read and its write survives", async () => {
    entryFile("kb-fit-aaaaaaa", "s1");
    writeSections(roots, [mk("s1", { entryIds: ["kb-fit-aaaaaaa"] })]);
    // a crashed commit left an intent: the entry is live (create, no prev), its placement is not in the ledger yet
    const text = readFileSync(join(entriesDir(roots, "fit"), "kb-fit-aaaaaaa.md"), "utf-8");
    mkdirSync(join(roots.opsRoot, "ledger"), { recursive: true });
    writeIntent(roots, {
      hash: "h1",
      entryId: "kb-fit-aaaaaaa",
      domain: "fit",
      expect: intentDigest(text),
      events: [
        ev.contribution({ from: "w1", denTopicId: "t", hash: "h1", prevHash: null, domainHint: "fit" }),
        ev.entryPlaced({ entryId: "kb-fit-aaaaaaa", sectionId: "s1", basis: "routed", fit: 0.9 }),
      ],
    });
    let landed = false;
    const commit = () => {
      if (landed) return;
      landed = true;
      entryFile("kb-fit-ccccccc", "s1");
      recordEntryMoves(roots, [{ id: "kb-fit-ccccccc", to: "s1" }]);
    };
    // the first tree write of the tick is the replay's: look at the file right after it (a later tick-start heal would mask a loss)
    let afterReplayWrite: string[] | undefined;
    const snap = () => {
      afterReplayWrite ??= readSections(roots).find((s) => String(s.id) === "s1")!.entryIds;
    };
    await tick({
      writer: {
        ...defaultSweepWriter,
        writeSections: async (r: KbRoots, s: never[]) => {
          commit();
          await defaultSweepWriter.writeSections(r, s);
          snap();
        },
        writeSectionsMerged: async (r: KbRoots, s: never[], t: Set<string>) => {
          commit();
          await (defaultSweepWriter as any).writeSectionsMerged(r, s, t);
          snap();
        },
      },
    });
    expect(landed).toBe(true);
    expect(afterReplayWrite).toEqual(["kb-fit-aaaaaaa", "kb-fit-ccccccc"]);
  });
});
