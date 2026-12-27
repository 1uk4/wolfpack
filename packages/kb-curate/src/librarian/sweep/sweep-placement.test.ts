import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { sweep } from "./sweep.js";
import { readSections, writeSections, readSectionIndex } from "@wolfpack/kb-store/store";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Section } from "@wolfpack/kb-core/knowledge";

describe("sweep: a new entry is only placed in its own domain's sections", () => {
  let base: string;
  let roots: KbRoots;
  const VEC = [0.5, 0.5, 0.0];

  const engine = {
    call: vi.fn(async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "classifyToSection") return schema.parse({ section: "NEW", confidence: "low" });
      return schema.parse({
        title: "Poker job application",
        kind: { type: "fact" },
        summary: "A personal job application at a poker company",
        detail: "Detail",
        confidence: "high",
        facets: {},
        properties: {},
        proposedRelations: [],
      });
    }),
    usage: { summarize: () => ({}) },
  } as unknown as Engine;

  const root = (id: string, domain: string): Section =>
    ({
      id,
      domain,
      parent: null,
      depth: 0,
      label: id,
      title: `Root ${id}`,
      centroid: VEC,
      memberCount: 1,
      childIds: [],
      summary: "s",
      summaryHash: "h",
      dirty: false,
      memberCountAtLastLabel: 1,
      created: "2026-10-01",
      updated: "2026-10-01",
    }) as unknown as Section;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-place-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    mkdirSync(join(roots.opsRoot, "inbox", "w1"), { recursive: true });
    mkdirSync(join(roots.kbBase, "domains", "personal", "entries"), { recursive: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ embedding: VEC }))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(base, { recursive: true, force: true });
  });

  it("routes a personal contribution into a personal section even when another domain's section comes first", async () => {
    // Another domain's root is listed first and matches the entry exactly.
    writeSections(roots, [root("sec-acme-aaaaaa", "acme"), root("sec-personal-bbbbbb", "personal")]);
    writeFileSync(
      join(roots.opsRoot, "inbox", "w1", "job-app-abc.md"),
      [
        "---",
        "from: w1",
        "den_topic_id: job-app",
        "change: create",
        "content_hash: sha256:abc",
        "prev_hash: null",
        "domain_hint: personal",
        "submitted: 2026-10-20T01:00:00Z",
        "---",
        "",
        "Applied to a poker platform",
        "",
      ].join("\n"),
    );

    const result = await sweep({ engine, roots, loadEntryVectors: async () => [] });

    expect(result.errors).toBe(0);
    const dir = join(roots.kbBase, "domains", "personal", "entries");
    const [file] = readdirSync(dir).filter((f) => f.endsWith(".md"));
    const text = readFileSync(join(dir, file), "utf8");
    expect(text).not.toMatch(/^section:/m); // flat entry: membership is only in _sections.json
    const section = readSectionIndex(roots).get(file.slice(0, -3));
    expect(section).toBe("sec-personal-bbbbbb");
  });
});

describe("sweep: never opens a section from a generic label (work-wolfpack-YFm2DWx)", () => {
  let base: string;
  let roots: KbRoots;
  const VEC = [0.5, 0.5, 0.0];
  const engine = {
    call: vi.fn(async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "classifyToSection") return schema.parse({ section: "NEW", confidence: "low" });
      return schema.parse({
        title: "Shipped work log",
        kind: { type: "fact" },
        summary: "Delivered",
        detail: "D",
        confidence: "high",
        facets: {},
        properties: {},
        proposedRelations: [],
      });
    }),
    usage: { summarize: () => ({}) },
  } as unknown as Engine;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-generic-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    mkdirSync(join(roots.opsRoot, "inbox", "w1"), { recursive: true });
    mkdirSync(join(roots.kbBase, "domains", "personal", "entries"), { recursive: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ embedding: VEC }))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(base, { recursive: true, force: true });
  });

  it("does not create a top-level section titled Delivered from a cluster summary of 'Delivered'", async () => {
    writeFileSync(
      join(roots.opsRoot, "inbox", "w1", "x-abc.md"),
      [
        "---",
        "from: w1",
        "den_topic_id: work-wolfpack-Lu9c0ij",
        "change: create",
        "content_hash: sha256:abc",
        "prev_hash: null",
        "domain_hint: personal",
        "submitted: 2026-10-20T01:00:00Z",
        "---",
        "",
        "Delivered",
        "",
      ].join("\n"),
    );
    const result = await sweep({ engine, roots, loadEntryVectors: async () => [] });
    expect(result.errors).toBe(0);
    const sections = readSections(roots);
    expect(sections.length).toBeGreaterThan(0); // the entry still lands somewhere
    expect(sections.map((s) => `${s.label} ${s.title}`.toLowerCase()).join(" ")).not.toContain("delivered");
  });
});
