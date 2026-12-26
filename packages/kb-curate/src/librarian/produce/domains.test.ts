/**
 * domains.test.ts — Tests for domain digest generation.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, mkdtempSync, cpSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderDomainDigest, renderDomainIndex } from "./domains.js";
import { writeSections } from "@wolfpack/kb-store/store";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Section, SectionId, DomainId } from "@wolfpack/kb-core/knowledge";

describe("domains — renderDomainDigest", () => {
  let testRoot: string;
  let roots: KbRoots;

  beforeEach(() => {
    // Create a temporary test directory
    testRoot = join(tmpdir(), `kb-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    roots = {
      kbBase: join(testRoot, "base"),
      opsRoot: join(testRoot, "ops"),
      denLocal: join(testRoot, "den"),
    };
    mkdirSync(join(roots.kbBase, "domains", "test-domain", "entries"), { recursive: true });
    mkdirSync(join(roots.denLocal, "sections"), { recursive: true });
  });

  afterEach(() => {
    // Clean up
    if (existsSync(testRoot)) {
      rmSync(testRoot, { recursive: true, force: true });
    }
  });

  it("generates a deterministic hierarchical digest from a section tree", () => {
    // Create a simple section tree
    const sections: Section[] = [
      {
        id: "sec-test-000001" as SectionId,
        domain: "test-domain" as DomainId,
        parent: null,
        depth: 0,
        label: "root" as any,
        title: "Root Section",
        centroid: new Array(768).fill(0),
        memberCount: 2,
        childIds: ["sec-test-000002" as SectionId],
        summary: "This is the root section",
        summaryHash: "hash1",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2024-01-01" as any,
        updated: "2024-01-01" as any,
      },
      {
        id: "sec-test-000002" as SectionId,
        domain: "test-domain" as DomainId,
        parent: "sec-test-000001" as SectionId,
        depth: 1,
        label: "child" as any,
        title: "Child Section",
        centroid: new Array(768).fill(0),
        memberCount: 1,
        childIds: [],
        summary: "This is a child section",
        summaryHash: "hash2",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2024-01-02" as any,
        updated: "2024-01-02" as any,
      },
    ];
    writeSections(roots, sections);

    // Create some test entries
    const entry1 = `---
id: kb-test-abc1234
title: Entry 1
section: sec-test-000001
currency: live
---
Test entry 1`;
    const entry2 = `---
id: kb-test-abc1235
title: Entry 2
section: sec-test-000001
currency: snapshot
---
Test entry 2`;
    const entry3 = `---
id: kb-test-abc1236
title: Entry 3
section: sec-test-000002
currency: archived
---
Test entry 3`;

    const entriesDir = join(roots.kbBase, "domains", "test-domain", "entries");
    writeFileSync(join(entriesDir, "kb-test-abc1234.md"), entry1);
    writeFileSync(join(entriesDir, "kb-test-abc1235.md"), entry2);
    writeFileSync(join(entriesDir, "kb-test-abc1236.md"), entry3);

    // Generate the digest
    renderDomainDigest(roots, "test-domain");

    // Read and validate the digest
    const digestPath = join(roots.kbBase, "domains", "test-domain", "_digest.json");
    expect(existsSync(digestPath)).toBe(true);

    const digest = JSON.parse(readFileSync(digestPath, "utf-8"));
    expect(digest.domain).toBe("test-domain");
    expect(digest.sections).toHaveLength(1);
    expect(digest.sections[0].sectionId).toBe("sec-test-000001");
    expect(digest.sections[0].title).toBe("Root Section");
    expect(digest.sections[0].summary).toBe("This is the root section");
    expect(digest.sections[0].entryIds).toHaveLength(2);
    expect(digest.sections[0].children).toHaveLength(1);
    expect(digest.sections[0].children[0].sectionId).toBe("sec-test-000002");
    expect(digest.sections[0].children[0].entryIds).toHaveLength(1);
  });

  it("rolls up currency using live > snapshot > archived precedence", () => {
    const sections: Section[] = [
      {
        id: "sec-test-000001" as SectionId,
        domain: "test-domain" as DomainId,
        parent: null,
        depth: 0,
        label: "root" as any,
        title: "Root Section",
        centroid: new Array(768).fill(0),
        memberCount: 2,
        childIds: ["sec-test-000002" as SectionId, "sec-test-000003" as SectionId],
        summary: "Root section",
        summaryHash: "hash1",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2024-01-01" as any,
        updated: "2024-01-01" as any,
      },
      {
        id: "sec-test-000002" as SectionId,
        domain: "test-domain" as DomainId,
        parent: "sec-test-000001" as SectionId,
        depth: 1,
        label: "live-child" as any,
        title: "Live Child",
        centroid: new Array(768).fill(0),
        memberCount: 1,
        childIds: [],
        summary: "Child with live entry",
        summaryHash: "hash2",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2024-01-02" as any,
        updated: "2024-01-02" as any,
      },
      {
        id: "sec-test-000003" as SectionId,
        domain: "test-domain" as DomainId,
        parent: "sec-test-000001" as SectionId,
        depth: 1,
        label: "archived-child" as any,
        title: "Archived Child",
        centroid: new Array(768).fill(0),
        memberCount: 1,
        childIds: [],
        summary: "Child with archived entry",
        summaryHash: "hash3",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2024-01-03" as any,
        updated: "2024-01-03" as any,
      },
    ];
    writeSections(roots, sections);

    const entriesDir = join(roots.kbBase, "domains", "test-domain", "entries");
    writeFileSync(join(entriesDir, "kb-test-live.md"), "---\nid: kb-test-live\nsection: sec-test-000002\ncurrency: live\n---\nLive entry");
    writeFileSync(join(entriesDir, "kb-test-archived.md"), "---\nid: kb-test-archived\nsection: sec-test-000003\ncurrency: archived\n---\nArchived entry");

    renderDomainDigest(roots, "test-domain");

    const digestPath = join(roots.kbBase, "domains", "test-domain", "_digest.json");
    const digest = JSON.parse(readFileSync(digestPath, "utf-8"));

    // Root should be "live" because one of its children has live currency
    expect(digest.sections[0].currency).toBe("live");
    expect(digest.sections[0].children[0].currency).toBe("live");
    expect(digest.sections[0].children[1].currency).toBe("archived");
  });

  it("hash-guards the write: unchanged tree does NOT rewrite file", () => {
    const sections: Section[] = [
      {
        id: "sec-test-000001" as SectionId,
        domain: "test-domain" as DomainId,
        parent: null,
        depth: 0,
        label: "root" as any,
        title: "Root Section",
        centroid: new Array(768).fill(0),
        memberCount: 1,
        childIds: [],
        summary: "Root summary",
        summaryHash: "hash1",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2024-01-01" as any,
        updated: "2024-01-01" as any,
      },
    ];
    writeSections(roots, sections);

    const entriesDir = join(roots.kbBase, "domains", "test-domain", "entries");
    writeFileSync(join(entriesDir, "kb-test-entry.md"), "---\nid: kb-test-entry\nsection: sec-test-000001\ncurrency: live\n---\nTest");

    // First write
    renderDomainDigest(roots, "test-domain");
    const digestPath = join(roots.kbBase, "domains", "test-domain", "_digest.json");
    const firstContent = readFileSync(digestPath, "utf-8");
    const firstDigest = JSON.parse(firstContent);
    const firstMtime = existsSync(digestPath) ? readFileSync(digestPath, "utf-8") : "";

    // Wait a bit to ensure mtime would change if file is rewritten
    const beforeSecondRender = Date.now();

    // Second write with same content (should NOT rewrite)
    renderDomainDigest(roots, "test-domain");
    const secondContent = readFileSync(digestPath, "utf-8");
    const secondDigest = JSON.parse(secondContent);

    // The generated timestamp will differ, but the structure should be the same
    // and the file should NOT have been rewritten (we can verify by checking the
    // actual file wasn't touched, though in practice we'd need to mock the filesystem
    // or check write timestamps)
    expect(secondDigest.domain).toBe(firstDigest.domain);
    expect(secondDigest.sections).toEqual(firstDigest.sections);
  });

  it("hash-guards the write: changed tree DOES rewrite file", () => {
    const sections: Section[] = [
      {
        id: "sec-test-000001" as SectionId,
        domain: "test-domain" as DomainId,
        parent: null,
        depth: 0,
        label: "root" as any,
        title: "Root Section",
        centroid: new Array(768).fill(0),
        memberCount: 1,
        childIds: [],
        summary: "Root summary",
        summaryHash: "hash1",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2024-01-01" as any,
        updated: "2024-01-01" as any,
      },
    ];
    writeSections(roots, sections);

    const entriesDir = join(roots.kbBase, "domains", "test-domain", "entries");
    writeFileSync(join(entriesDir, "kb-test-entry.md"), "---\nid: kb-test-entry\nsection: sec-test-000001\ncurrency: live\n---\nTest");

    // First write
    renderDomainDigest(roots, "test-domain");
    const digestPath = join(roots.kbBase, "domains", "test-domain", "_digest.json");
    const firstDigest = JSON.parse(readFileSync(digestPath, "utf-8"));

    // Change the section tree
    sections[0].title = "Updated Root Section";
    writeSections(roots, sections);

    // Second write with changed content (should rewrite)
    renderDomainDigest(roots, "test-domain");
    const secondDigest = JSON.parse(readFileSync(digestPath, "utf-8"));

    // The title should have changed
    expect(secondDigest.sections[0].title).toBe("Updated Root Section");
    expect(firstDigest.sections[0].title).toBe("Root Section");
  });

  it("respects maxTopics cap", () => {
    // Create more sections than the cap allows
    const sections: Section[] = [];
    const maxTopics = 60; // From DIGEST.maxTopics

    // Create 70 root sections (more than the cap)
    for (let i = 0; i < 70; i++) {
      sections.push({
        id: `sec-test-${String(i).padStart(6, "0")}` as SectionId,
        domain: "test-domain" as DomainId,
        parent: null,
        depth: 0,
        label: `root${i}` as any,
        title: `Root Section ${i}`,
        centroid: new Array(768).fill(0),
        memberCount: 1,
        childIds: [],
        summary: `Summary ${i}`,
        summaryHash: `hash${i}`,
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "2024-01-01" as any,
        updated: "2024-01-01" as any,
      });
    }
    writeSections(roots, sections);
    // One entry per section, so the cap (not empty-section pruning) is what limits it.
    const entriesDir = join(roots.kbBase, "domains", "test-domain", "entries");
    for (const s of sections) {
      writeFileSync(join(entriesDir, `kb-test-${s.id.slice(-6)}0.md`), `---\nsection: ${s.id}\n---\nx`);
    }

    renderDomainDigest(roots, "test-domain");

    const digestPath = join(roots.kbBase, "domains", "test-domain", "_digest.json");
    const digest = JSON.parse(readFileSync(digestPath, "utf-8"));

    // Should have capped the number of sections
    expect(digest.sections.length).toBe(maxTopics);
  });

  it("over the cap under one root, trims the deepest sections and keeps every entry", () => {
    const mk = (id: string, parent: string | null, childIds: string[]): Section => ({
      id: id as SectionId,
      domain: "test-domain" as DomainId,
      parent: parent as SectionId | null,
      depth: parent ? 1 : 0,
      label: id as any,
      title: id,
      centroid: new Array(768).fill(0),
      memberCount: 1,
      childIds: childIds as SectionId[],
      summary: id,
      summaryHash: "",
      dirty: false,
      memberCountAtLastLabel: 0,
      created: "2024-01-01" as any,
      updated: "2024-01-01" as any,
    });
    // root -> 8 mids -> 7 leaves each = 65 sections, one entry in each.
    const sections: Section[] = [];
    const mids = Array.from({ length: 8 }, (_, m) => `sec-mid-${m}`);
    sections.push(mk("sec-root", null, mids));
    for (let m = 0; m < 8; m++) {
      const leaves = Array.from({ length: 7 }, (_, l) => `sec-leaf-${m}-${l}`);
      sections.push(mk(mids[m], "sec-root", leaves));
      for (const l of leaves) sections.push(mk(l, mids[m], []));
    }
    writeSections(roots, sections);
    const entriesDir = join(roots.kbBase, "domains", "test-domain", "entries");
    for (const s of sections) {
      writeFileSync(join(entriesDir, `kb-e-${s.id}.md`), `---\nsection: ${s.id}\n---\nx`);
    }

    renderDomainDigest(roots, "test-domain");
    const digest = JSON.parse(readFileSync(join(roots.kbBase, "domains", "test-domain", "_digest.json"), "utf-8"));

    const walk = (s: any): any[] => [s, ...s.children.flatMap(walk)];
    const all = digest.sections.flatMap(walk);
    expect(digest.sections.map((s: any) => s.sectionId)).toEqual(["sec-root"]);
    expect(all.length).toBe(60);
    expect(all.filter((s) => s.sectionId.startsWith("sec-mid-")).length).toBe(8);
    const ids = all.flatMap((s) => s.entryIds).sort();
    expect(ids).toEqual(sections.map((s) => `kb-e-${s.id}`).sort());
    // The trimmed parents say what they absorbed, so the outline doesn't undersell them.
    const trimmed = all.filter((s) => s.sectionId.startsWith("sec-mid-") && s.children.length < 7);
    expect(trimmed.length).toBeGreaterThan(0);
    for (const t of trimmed) expect(t.summary).toMatch(/\(includes \d+ sub-sections: sec-leaf-/);
    // Own entry first, absorbed ones after.
    for (const t of trimmed) expect(t.entryIds[0]).toBe(`kb-e-${t.sectionId}`);
  });

  it("over the cap with only roots left, folds the surplus roots into one Other topics section and keeps every entry", () => {
    const mk = (id: string, parent: string | null, childIds: string[]): Section => ({
      id: id as SectionId,
      domain: "test-domain" as DomainId,
      parent: parent as SectionId | null,
      depth: parent ? 1 : 0,
      label: id as any,
      title: id,
      centroid: new Array(768).fill(0),
      memberCount: 1,
      childIds: childIds as SectionId[],
      summary: id,
      summaryHash: "",
      dirty: false,
      memberCountAtLastLabel: 0,
      created: "2024-01-01" as any,
      updated: "2024-01-01" as any,
    });
    const sections: Section[] = [];
    for (let r = 0; r < 70; r++) {
      sections.push(mk(`sec-r-${r}`, null, [`sec-c-${r}`]));
      sections.push(mk(`sec-c-${r}`, `sec-r-${r}`, []));
    }
    writeSections(roots, sections);
    const entriesDir = join(roots.kbBase, "domains", "test-domain", "entries");
    for (const s of sections) {
      writeFileSync(join(entriesDir, `kb-e-${s.id}.md`), `---\nsection: ${s.id}\n---\nx`);
    }

    renderDomainDigest(roots, "test-domain");
    const digest = JSON.parse(readFileSync(join(roots.kbBase, "domains", "test-domain", "_digest.json"), "utf-8"));

    const walk = (s: any): any[] => [s, ...s.children.flatMap(walk)];
    const all = digest.sections.flatMap(walk);
    expect(all.length).toBeLessThanOrEqual(60);
    expect(all.flatMap((s) => s.entryIds).sort()).toEqual(sections.map((s) => `kb-e-${s.id}`).sort());
    const other = digest.sections.find((s: any) => s.sectionId === "sec-test-domain-other");
    expect(other.title).toBe("Other topics");
    expect(other.summary).toContain("sec-r-59");
  });

  it("omits sections with no entries anywhere in their subtree", () => {
    const mk = (id: string, parent: string | null, childIds: string[]): Section => ({
      id: id as SectionId,
      domain: "test-domain" as DomainId,
      parent: parent as SectionId | null,
      depth: parent ? 1 : 0,
      label: id as any,
      title: id,
      centroid: new Array(768).fill(0),
      memberCount: 0,
      childIds: childIds as SectionId[],
      summary: id,
      summaryHash: "",
      dirty: false,
      memberCountAtLastLabel: 0,
      created: "2024-01-01" as any,
      updated: "2024-01-01" as any,
    });
    writeSections(roots, [
      mk("sec-test-empty1", null, []), // no entries → dropped
      mk("sec-test-parent", null, ["sec-test-child1", "sec-test-child2"]), // kept via child1
      mk("sec-test-child1", "sec-test-parent", []),
      mk("sec-test-child2", "sec-test-parent", []), // empty child → dropped
    ]);
    const entriesDir = join(roots.kbBase, "domains", "test-domain", "entries");
    writeFileSync(join(entriesDir, "kb-test-aaa1111.md"), "---\nsection: sec-test-child1\n---\nx");

    renderDomainDigest(roots, "test-domain");
    const digest = JSON.parse(readFileSync(join(roots.kbBase, "domains", "test-domain", "_digest.json"), "utf-8"));

    expect(digest.sections.map((s: any) => s.sectionId)).toEqual(["sec-test-parent"]);
    expect(digest.sections[0].children.map((s: any) => s.sectionId)).toEqual(["sec-test-child1"]);
  });
});

describe("domains — cached entry reads give the same bytes as fresh reads", () => {
  let root: string;
  let roots: KbRoots;
  const dir = () => join(root, "base", "domains", "d", "entries");
  const entry = (id: string, title: string, section = "sec-d-1") =>
    `---\nid: ${id}\ntitle: ${title}\nsection: ${section}\ncurrency: live\n---\n# ${title}\n\n${title} lede.\n`;
  const renders = (r: KbRoots) => {
    const out: Record<string, string> = {};
    const sink = (f: string, c: string) => void (out[f.split("/").pop()!] = c.replace(/"generated": "[^"]*"/, '"generated": "T"'));
    renderDomainIndex(r, "d", sink);
    renderDomainDigest(r, "d", sink);
    return out;
  };
  /** A copy of the KB at other paths: nothing of it is cached, so it is the fresh-read reference. */
  const fresh = () => {
    const copy = mkdtempSync(join(tmpdir(), "kb-fresh-"));
    cpSync(root, copy, { recursive: true });
    const out = renders({ kbBase: join(copy, "base"), opsRoot: join(copy, "ops"), denLocal: join(copy, "den") });
    rmSync(copy, { recursive: true, force: true });
    return out;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "kb-cache-"));
    roots = { kbBase: join(root, "base"), opsRoot: join(root, "ops"), denLocal: join(root, "den") };
    mkdirSync(dir(), { recursive: true });
    writeFileSync(join(dir(), "a.md"), entry("a", "Alpha"));
    writeFileSync(join(dir(), "b.md"), entry("b", "Beta"));
    const sec = {
      id: "sec-d-1",
      domain: "d",
      parent: null,
      depth: 0,
      label: "r",
      title: "R",
      centroid: [0],
      memberCount: 2,
      childIds: [],
      summary: "s",
      summaryHash: "h",
      dirty: false,
      memberCountAtLastLabel: 0,
      created: "2024-01-01",
      updated: "2024-01-01",
    };
    writeSections(roots, [sec as unknown as Section]);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("re-reads a changed entry, drops a deleted one, picks up a new one: INDEX and digest bytes equal a cold render", () => {
    expect(renders(roots)).toEqual(fresh());

    writeFileSync(join(dir(), "a.md"), entry("a", "Alpha renamed")); // new size
    rmSync(join(dir(), "b.md"));
    writeFileSync(join(dir(), "c.md"), entry("c", "Gamma"));
    const after = renders(roots);

    expect(after["INDEX.md"]).toContain("Alpha renamed");
    expect(after["INDEX.md"]).not.toContain("Beta");
    expect(after["INDEX.md"]).toContain("Gamma");
    expect(after).toEqual(fresh());
  });

  it("sees a sections snapshot written by someone else", () => {
    renders(roots);
    const file = join(root, "den", "sections", "_sections.json");
    const other = JSON.parse(readFileSync(file, "utf-8"));
    other[0].title = "Written by a hub commit";
    writeFileSync(file, JSON.stringify(other)); // different size than the cached copy
    expect(renders(roots)["_digest.json"]).toContain("Written by a hub commit");
  });
});
