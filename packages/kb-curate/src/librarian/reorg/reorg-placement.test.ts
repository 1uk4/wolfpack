import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "@wolfpack/engine";
import { reorg } from "./reorg.js";
import { readSections, writeSections } from "@wolfpack/kb-store/store";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Section } from "@wolfpack/kb-core/knowledge";

describe("reorg: entries are re-homed into their own domain's tree", () => {
  let base: string;
  let roots: KbRoots;
  const VEC = [0.5, 0.5, 0.0];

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

  const entry = (domain: string, id: string, section: string) => {
    const dir = join(roots.kbBase, "domains", domain, "entries");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.md`), `---\nid: ${id}\ntitle: ${id}\nsummary: s\nsection: ${section}\n---\n\nbody of ${id}\n`);
  };

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-reorg-place-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ embedding: VEC }))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(base, { recursive: true, force: true });
  });

  it("moves a personal entry out of a acme section into a personal one", async () => {
    writeSections(roots, [root("sec-acme-aaaaaa", "acme"), root("sec-personal-bbbbbb", "personal")]);
    entry("acme", "kb-acme-AAAAAAA", "sec-acme-aaaaaa");
    entry("personal", "kb-personal-BBBBBBB", "sec-personal-bbbbbb");
    entry("personal", "kb-personal-MISPLCD", "sec-acme-aaaaaa");

    const notes: string[] = [];
    const engine = { call: vi.fn(), usage: { summarize: () => ({}) } } as unknown as Engine;
    await reorg({ engine, roots, domains: ["personal"], dryRun: true, notify: (m) => notes.push(m) });

    expect(notes).toContain("  placed: kb-personal-MISPLCD → sec-personal-bbbbbb");
    expect(notes.some((n) => n.includes("kb-personal-BBBBBBB") && n.includes("placed:"))).toBe(false);
  });

  it("a 7-child parent is only reported as wide: no wrapper section is created", async () => {
    const kids = Array.from(
      { length: 7 },
      (_, i) => ({ ...root(`sec-personal-kid${i}x`, "personal"), parent: "sec-personal-parent", depth: 1, memberCount: 4 }) as unknown as Section,
    );
    const parent = { ...root("sec-personal-parent", "personal"), memberCount: 0, childIds: kids.map((k) => k.id) } as unknown as Section;
    writeSections(roots, [parent, ...kids]);
    kids.forEach((k, i) => {
      for (let j = 0; j < 4; j++) entry("personal", `kb-personal-K${i}E${j}ZZ`, String(k.id));
    });

    const notes: string[] = [];
    const engine = { call: vi.fn(), usage: { summarize: () => ({}) } } as unknown as Engine;
    await reorg({ engine, roots, domains: ["personal"], notify: (m) => notes.push(m) });

    const after = readSections(roots).filter((s) => String(s.domain) === "personal");
    expect(after.filter((s) => s.memberCount === 0 && !s.childIds.length)).toEqual([]);
    expect(after).toHaveLength(8); // parent + 7 children, nothing added
    expect(notes.some((n) => n.includes("soft limit"))).toBe(true);
    expect(notes.some((n) => n.includes("group children"))).toBe(false);
  });

  it("gives an entry nothing in its domain is close to a new section of its own domain", async () => {
    writeSections(roots, [root("sec-acme-aaaaaa", "acme"), { ...root("sec-personal-bbbbbb", "personal"), centroid: [0, 0, 1] } as Section]);
    entry("acme", "kb-acme-AAAAAAA", "sec-acme-aaaaaa");
    entry("personal", "kb-personal-MISPLCD", "sec-acme-aaaaaa");

    const notes: string[] = [];
    const engine = { call: vi.fn(), usage: { summarize: () => ({}) } } as unknown as Engine;
    await reorg({ engine, roots, domains: ["personal"], dryRun: true, notify: (m) => notes.push(m) });

    const line = notes.find((n) => n.includes("placed: kb-personal-MISPLCD"));
    expect(line).toMatch(/→ sec-personal-\S+ \(new section\)$/);
  });
});
