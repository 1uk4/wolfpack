import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { retireEntries, removeEmptySection } from "./retire.js";
import { readSections, writeSections } from "@wolfpack/kb-store/store";
import { readLedger, appendLedger, foldRegistry } from "@wolfpack/kb-store/store";
import { ev, resolveRetiredIds, type KbRoots } from "@wolfpack/kb-store/shared";

describe("removeEmptySection (live operator removal)", () => {
  let testRoot: string;
  let roots: KbRoots;
  const mk = (id: string) =>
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
    }) as never;
  beforeEach(() => {
    testRoot = join(tmpdir(), `kb-rmsec-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    roots = { kbBase: join(testRoot, "base"), opsRoot: join(testRoot, "ops"), denLocal: join(testRoot, "den") };
    mkdirSync(join(roots.kbBase, "domains", "fit", "entries"), { recursive: true });
    mkdirSync(join(roots.denLocal, "sections"), { recursive: true });
  });
  afterEach(() => rmSync(testRoot, { recursive: true, force: true }));

  it("removes an already-empty section with a section_removed event; dry run changes nothing; refuses non-empty and unknown", () => {
    writeFileSync(join(roots.kbBase, "domains", "fit", "entries", "kb-fit-aaaaaaa.md"), "---\ntitle: a\nsummary: s\nsection: sec-fit-full\n---\nbody");
    writeSections(roots, [mk("sec-fit-empty"), mk("sec-fit-full")]);

    expect(removeEmptySection(roots, "fit", "sec-fit-empty", { dryRun: true })).toEqual({ status: "would_remove", removed: ["sec-fit-empty"] });
    expect(readSections(roots).length).toBe(2);
    expect(readLedger(roots).filter((e) => e.t === "section_removed")).toEqual([]);

    expect(removeEmptySection(roots, "fit", "sec-fit-full").status).toBe("not_empty");
    expect(removeEmptySection(roots, "fit", "sec-fit-nope").status).toBe("not_found");

    expect(removeEmptySection(roots, "fit", "sec-fit-empty")).toEqual({ status: "removed", removed: ["sec-fit-empty"] });
    expect(readSections(roots).map((s) => s.id)).toEqual(["sec-fit-full"]);
    expect(readLedger(roots).filter((e) => e.t === "section_removed")).toMatchObject([{ sectionId: "sec-fit-empty" }]);
  });
});

describe("retireEntries", () => {
  let testRoot: string;
  let roots: KbRoots;
  const d = (...p: string[]) => join(roots.kbBase, "domains", "fit", ...p);

  /** One registry topic per canonical id, with the given entries on disk. */
  function seed(topics: Record<string, string[]>): void {
    const events = Object.entries(topics).flatMap(([canonical, entries]) => [
      ...entries.map((e) => ev.entryWritten(e, canonical, "create")),
      ev.aliased("owner", `topic-${canonical}`, canonical, "h"),
    ]);
    appendLedger(roots, events);
    for (const e of Object.values(topics).flat()) {
      writeFileSync(d("entries", `${e}.md`), `---\ntitle: ${e}\nsummary: s\n---\nbody`);
    }
  }

  beforeEach(() => {
    testRoot = join(tmpdir(), `kb-retire-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    roots = {
      kbBase: join(testRoot, "base"),
      opsRoot: join(testRoot, "ops"),
      denLocal: join(testRoot, "den"),
    };
    mkdirSync(d("entries"), { recursive: true });
    mkdirSync(join(roots.denLocal, "sections"), { recursive: true });
  });

  afterEach(() => rmSync(testRoot, { recursive: true, force: true }));

  it("deletes the file, records the event, and empties the domain's projections", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"] });

    const r = retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "user deleted" });

    expect(r.retired).toEqual([{ entryId: "kb-fit-aaaaaaa", domain: "fit", hadFile: true }]);
    expect(r.domains).toEqual(["fit"]);
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(false);

    const retired = readLedger(roots).filter((e) => e.t === "entry_retired");
    expect(retired).toMatchObject([{ entryId: "kb-fit-aaaaaaa", reason: "user deleted" }]);
    expect(foldRegistry(readLedger(roots)).size).toBe(0);

    // The emptied domain's registry is still rewritten, without the topic.
    const registry = readFileSync(d("_registry.md"), "utf-8");
    expect(registry).toContain("# fit — topic registry");
    expect(registry).not.toContain("kb-fit-aaaaaaa");
    expect(readFileSync(d("INDEX.md"), "utf-8")).toContain("0 entries");
  });

  it("moves the entry to retired/ as status retired, indexes it in RETIRED.md, and keeps it out of INDEX.md and sections", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"], "kb-fit-bbbbbbb": ["kb-fit-bbbbbbb"] });
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: Pizza dough\nsummary: hydration of dough\nsection: sec-fit-aaaaaa\n---\nbody");
    writeSections(roots, [
      {
        id: "sec-fit-aaaaaa",
        domain: "fit",
        parent: null,
        depth: 0,
        label: "x",
        title: "x",
        centroid: [],
        memberCount: 1,
        childIds: [],
        summary: "s",
        summaryHash: "",
        dirty: false,
        memberCountAtLastLabel: 1,
        created: "2026-11-01",
        updated: "2026-11-01",
      } as never,
    ]);

    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "user deleted" });

    const file = readFileSync(d("retired", "kb-fit-aaaaaaa.md"), "utf-8");
    expect(file).toMatch(/^status: retired$/m);
    expect(file).toMatch(/^retiredAt: \d{4}-\d\d-\d\dT/m);
    expect(file).toContain('retiredReason: "user deleted"');
    expect(file).toContain("hydration of dough");
    expect(readFileSync(d("RETIRED.md"), "utf-8")).toContain("- [[kb-fit-aaaaaaa|Pizza dough]] — hydration of dough");
    expect(readFileSync(d("INDEX.md"), "utf-8")).not.toContain("kb-fit-aaaaaaa");
    expect(readFileSync(d("INDEX.md"), "utf-8")).toContain("kb-fit-bbbbbbb");
    expect(readSections(roots)).toEqual([]);
    expect(readdirSync(d("versions", "kb-fit-aaaaaaa")).some((n) => n.endsWith("-retired.md"))).toBe(true);
  });

  it("a retire run heals a stale RETIRED.md even for ids that are already gone, and finishes a move that left both files", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"] });
    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "user deleted" });
    writeFileSync(d("RETIRED.md"), "# fit\n\n0 retired entries.\n"); // stale index
    expect(retireEntries(roots, ["kb-fit-aaaaaaa"]).notFound).toEqual(["kb-fit-aaaaaaa"]);
    expect(readFileSync(d("RETIRED.md"), "utf-8")).toContain("[[kb-fit-aaaaaaa|kb-fit-aaaaaaa]]");
    // both files present (crash between the retired write and the live removal)
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: kb-fit-aaaaaaa\nsummary: s\n---\nbody");
    expect(retireEntries(roots, ["kb-fit-aaaaaaa"]).retired).toHaveLength(1);
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(false);
  });

  it("removes a section left empty by the retire, and keeps the ones that still hold entries", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"], "kb-fit-bbbbbbb": ["kb-fit-bbbbbbb"] });
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: a\nsummary: s\nsection: sec-fit-aaaaaa\n---\nbody");
    writeFileSync(d("entries", "kb-fit-bbbbbbb.md"), "---\ntitle: b\nsummary: s\nsection: sec-fit-bbbbbb\n---\nbody");
    const mk = (id: string) =>
      ({
        id,
        domain: "fit",
        parent: null,
        depth: 0,
        label: id,
        title: id,
        centroid: [],
        memberCount: 1,
        childIds: [],
        summary: "s",
        summaryHash: "",
        dirty: false,
        memberCountAtLastLabel: 1,
        created: "2026-11-01",
        updated: "2026-11-01",
      }) as never;
    writeSections(roots, [mk("sec-fit-aaaaaa"), mk("sec-fit-bbbbbb")]);

    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "user deleted" });

    expect(readSections(roots).map((s) => s.id)).toEqual(["sec-fit-bbbbbb"]);
    expect(readLedger(roots).filter((e) => e.t === "section_removed")).toMatchObject([{ sectionId: "sec-fit-aaaaaa" }]);
  });

  it("cascades: retiring the last entry of a child also removes the parent section left with nothing", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"] });
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), "---\ntitle: a\nsummary: s\nsection: sec-fit-child1\n---\nbody");
    const mk = (id: string, parent: string | null, childIds: string[]) =>
      ({
        id,
        domain: "fit",
        parent,
        depth: parent ? 1 : 0,
        label: id,
        title: id,
        centroid: [],
        memberCount: 0,
        childIds,
        summary: "s",
        summaryHash: "",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2026-11-01",
        updated: "2026-11-01",
      }) as never;
    writeSections(roots, [mk("sec-fit-parent", null, ["sec-fit-child1"]), mk("sec-fit-child1", "sec-fit-parent", [])]);

    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "user deleted" });

    expect(readSections(roots)).toEqual([]);
    expect(
      readLedger(roots)
        .filter((e) => e.t === "section_removed")
        .map((e) => (e as { sectionId: string }).sectionId)
        .sort(),
    ).toEqual(["sec-fit-child1", "sec-fit-parent"]);
  });

  it("records survivors: explicit ones win, a 'merged into' reason names one, no replacement is an explicit empty list", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"], "kb-fit-bbbbbbb": ["kb-fit-bbbbbbb"], "kb-fit-ccccccc": ["kb-fit-ccccccc"] });
    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "split into parts", survivors: ["kb-fit-sss1111", "kb-fit-sss2222"] });
    retireEntries(roots, ["kb-fit-bbbbbbb"], { reason: "merged into kb-fit-sss3333" });
    retireEntries(roots, ["kb-fit-ccccccc"], { reason: "user deleted" });
    const retired = readLedger(roots).filter((e) => e.t === "entry_retired");
    expect(retired).toMatchObject([
      { entryId: "kb-fit-aaaaaaa", survivors: ["kb-fit-sss1111", "kb-fit-sss2222"] },
      { entryId: "kb-fit-bbbbbbb", survivors: ["kb-fit-sss3333"] },
      { entryId: "kb-fit-ccccccc", survivors: [] },
    ]);
  });

  it("stamps the archived copy with the first structured survivor even when the reason names none", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"] });
    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "split into parts", survivors: ["kb-fit-sss1111", "kb-fit-sss2222"] });
    const dir = d("versions", "kb-fit-aaaaaaa");
    const copy = readFileSync(
      join(
        dir,
        readdirSync(dir).find((f) => f.endsWith("-retired.md"))!,
      ),
      "utf-8",
    );
    expect(copy).toContain("retiredInto: kb-fit-sss1111");
  });

  it("refuses an anchored entry unless forced, names the ids, and retires nothing", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"], "kb-fit-bbbbbbb": ["kb-fit-bbbbbbb"] });
    writeFileSync(d("entries", "kb-fit-aaaaaaa.md"), `---\ntitle: a\nanchor: work-fit-FEAT001\nsummary: s\n---\nbody`);
    expect(() => retireEntries(roots, ["kb-fit-bbbbbbb", "kb-fit-aaaaaaa"], { reason: "cleanup" })).toThrow(
      /kb-fit-aaaaaaa \(anchor work-fit-FEAT001\).*--force/,
    );
    // all or nothing: the unanchored one stayed too
    expect(existsSync(d("entries", "kb-fit-bbbbbbb.md"))).toBe(true);
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(true);
    expect(readLedger(roots).filter((e) => e.t === "entry_retired")).toHaveLength(0);
    // a dry run refuses too
    expect(() => retireEntries(roots, ["kb-fit-aaaaaaa"], { dryRun: true })).toThrow(/anchored/);

    const r = retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "owner decision", force: true });
    expect(r.retired).toEqual([{ entryId: "kb-fit-aaaaaaa", domain: "fit", hadFile: true }]);
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(false);
  });

  it("unanchored entries retire as before", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"] });
    expect(retireEntries(roots, ["kb-fit-aaaaaaa"]).retired).toHaveLength(1);
  });

  it("keeps a topic that still has other entries", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa", "kb-fit-bbbbbbb"] });

    retireEntries(roots, ["kb-fit-bbbbbbb"]);

    const topic = foldRegistry(readLedger(roots)).get("kb-fit-aaaaaaa");
    expect(topic?.entries).toEqual(["kb-fit-aaaaaaa"]);
    expect(topic?.aliases).toHaveLength(1);
    expect(readFileSync(d("_registry.md"), "utf-8")).not.toContain("kb-fit-bbbbbbb");
  });

  it("retires a registry-only entry whose file is already gone", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"] });
    rmSync(d("entries", "kb-fit-aaaaaaa.md"));

    const r = retireEntries(roots, ["kb-fit-aaaaaaa"]);

    expect(r.retired).toEqual([{ entryId: "kb-fit-aaaaaaa", domain: "fit", hadFile: false }]);
    expect(foldRegistry(readLedger(roots)).size).toBe(0);
  });

  it("reports unknown ids and writes nothing on dry-run", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"] });
    const before = readLedger(roots).length;

    const r = retireEntries(roots, ["kb-fit-aaaaaaa", "kb-fit-zzzzzzz"], { dryRun: true });

    expect(r.retired.map((x) => x.entryId)).toEqual(["kb-fit-aaaaaaa"]);
    expect(r.notFound).toEqual(["kb-fit-zzzzzzz"]);
    expect(readLedger(roots)).toHaveLength(before);
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(true);
  });

  it("rejects malformed ids before touching anything", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"] });
    expect(() => retireEntries(roots, ["kb-fit-aaaaaaa", "../etc/passwd"])).toThrow(/not entry ids/);
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(true);
  });

  it("records the survivor a reason names in the retired copy, so a wolf can follow it", () => {
    seed({ "kb-fit-aaaaaaa": ["kb-fit-aaaaaaa"], "kb-fit-bbbbbbb": ["kb-fit-bbbbbbb"] });
    retireEntries(roots, ["kb-fit-aaaaaaa"], { reason: "merged into kb-fit-bbbbbbb" });
    const dir = d("versions", "kb-fit-aaaaaaa");
    const f = readdirSync(dir).find((n) => n.endsWith("-retired.md"))!;
    const md = readFileSync(join(dir, f), "utf-8");
    expect(md).toMatch(/^---\nretired: "merged into kb-fit-bbbbbbb"\nretiredInto: kb-fit-bbbbbbb\ntitle: kb-fit-aaaaaaa/);
    expect(md).toContain("body");
    expect(existsSync(d("entries", "kb-fit-aaaaaaa.md"))).toBe(false);
    expect(resolveRetiredIds(roots, ["kb-fit-aaaaaaa"])).toEqual(["kb-fit-bbbbbbb"]);
  });
});
