import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { entriesDir, type KbRoots } from "@wolfpack/kb-store/shared";
import { sweep } from "./sweep.js";
import { readSections } from "@wolfpack/kb-store/store";
import { buildFlatKb } from "../state/flat-fixture.js";
import type { Namer } from "../rebuild/rebuild.js";
import type { Partitioner } from "../tree/llm-split.js";
import type { EntryVector } from "../tree/route.js";

// sweep() on a flat KB (membership only in _sections.json, no section: line on any entry file).
describe("sweep on a flat KB", () => {
  let base: string;
  let roots: KbRoots;
  let known: Map<string, number[]>;
  let seq = 0;
  const engine = {
    call: vi.fn(async (step: string, schema: { parse: (v: unknown) => unknown }) => {
      if (step === "classifyToSection") return schema.parse({ section: "sec-wp-aaaaaa", confidence: "high" });
      if (step === "matchSubject") return schema.parse({ match: "new", reason: "different" });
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
  const namer: Namer = async (c) => ({ title: c.fixedTitle ?? "Named", summary: "about things" });
  const partitioner: Partitioner = async ({ members }) => ({
    categories: [
      { name: "Alpha topic", ids: members.filter((m) => !m.id.startsWith("b-") && !m.id.startsWith("c-")).map((m) => m.id) },
      { name: "Beta topic", ids: members.filter((m) => m.id.startsWith("b-")).map((m) => m.id) },
      { name: "Gamma topic", ids: members.filter((m) => m.id.startsWith("c-")).map((m) => m.id) },
    ],
    doesntFit: [],
  });

  const drop = (extra = "") => {
    const name = `c${++seq}`;
    writeFileSync(
      join(roots.opsRoot, "inbox", "w1", `${name}.md`),
      `---\nfrom: w1\nden_topic_id: ${name}\n${extra || "change: create\n"}content_hash: sha256:abc${seq}\nprev_hash: null\ndomain_hint: wp\nsubmitted: 2026-10-20T01:00:00Z\n---\n\nSomething ${seq}\n`,
    );
  };
  const tick = () =>
    sweep({
      engine,
      roots,
      namer,
      partitioner,
      replaceDryRun: true,
      getEmbedder: () => ({ embed: async () => [1, 0.09, 0, 0] }),
      loadEntryVectors: async (): Promise<EntryVector[]> =>
        readdirSync(entriesDir(roots, "wp"))
          .filter((f) => f.endsWith(".md"))
          .map((f) => f.slice(0, -3))
          .map((id) => ({ entryId: id, canonicalId: id, domain: "wp", vector: known.get(id) ?? [1, 0.09, 0, 0] })),
    } as never);
  // no entry file has a section: line, and every entry file is listed in exactly one section
  const expectFlat = () => {
    const files = readdirSync(entriesDir(roots, "wp")).filter((f) => f.endsWith(".md"));
    for (const f of files) expect(readFileSync(join(entriesDir(roots, "wp"), f), "utf8")).not.toMatch(/^section:/m);
    const listed = readSections(roots)
      .flatMap((s) => s.entryIds ?? [])
      .sort();
    expect(listed).toEqual(files.map((f) => f.slice(0, -3)).sort());
  };
  const seed = (ids: string[]) => {
    buildFlatKb(roots, { domain: "wp", sections: [{ id: "sec-wp-aaaaaa", title: "Things", entries: ids }] });
    ids.forEach((id, i) => known.set(id, id.startsWith("c-") ? [0.01 * i, 0, 1, 0] : id.startsWith("b-") ? [0.01 * i, 1, 0, 0] : [1, 0.01 * i, 0, 0]));
  };

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-sweep-flat-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    mkdirSync(join(roots.opsRoot, "inbox", "w1"), { recursive: true });
    known = new Map();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ embedding: [1, 0.09, 0, 0] }))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(base, { recursive: true, force: true });
  });

  it("a created entry is listed once and its file gets no section: line", async () => {
    seed(["a-00", "a-01"]);
    drop();
    const r = await tick();
    expect(r.created).toBe(1);
    expectFlat();
  });

  it("a merge into an existing entry keeps it listed once, still without a line", async () => {
    seed(["kb-wp-AAAAAAA", "kb-wp-BBBBBBB"]);
    drop("change: update\nbase_hash: sha256:abcd\ntargets: kb-wp-AAAAAAA\n");
    const r = await tick();
    expect(r.merged).toBe(1);
    expectFlat();
    expect(readSections(roots).find((s) => (s.entryIds ?? []).includes("kb-wp-AAAAAAA"))!.id).toBe("sec-wp-aaaaaa");
  });

  it("the entry that overfills a section splits it into children listing each entry once, no lines written", async () => {
    seed(["a", "b", "c"].flatMap((p) => Array.from({ length: 4 }, (_, i) => `${p}-0${i}`)));
    drop();
    await tick();
    const secs = readSections(roots);
    expect(
      secs
        .filter((s) => s.parent === "sec-wp-aaaaaa")
        .map((s) => s.title)
        .sort(),
    ).toEqual(["Alpha topic", "Beta topic", "Gamma topic"]);
    expectFlat();
  });
});
