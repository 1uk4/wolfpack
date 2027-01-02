import { mkdtempSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KbMirror, kbDomainsRoot, formatKbSearchLines, parseKbSearchHits } from "./mirror.js";

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "kbm-"));
  const entry = (d: string, id: string, title: string, summary: string, body: string) => {
    mkdirSync(join(root, d, "entries"), { recursive: true });
    writeFileSync(join(root, d, "entries", `${id}.md`), `---\ntitle: ${title}\nsummary: ${summary}\n---\n${body}\n`);
  };
  entry("alpha", "kb-alpha-a1", "Deploy procedure", "How releases go out", "Run the pipeline and watch rollout.");
  entry("alpha", "kb-alpha-a2", "Rollout notes", "Misc", "deploy deploy deploy");
  entry("alpha", "kb-alpha-a3", "Loose entry", "Not in a section", "nothing");
  entry("beta", "kb-beta-b1", "Deploy secrets", "Secret deploy", "hidden");
  writeFileSync(
    join(root, "alpha", "_digest.json"),
    JSON.stringify({
      sections: [
        {
          sectionId: "sec-alpha-top",
          title: "Ops",
          summary: "Operations",
          entryIds: [],
          children: [
            {
              sectionId: "sec-alpha-kid",
              title: "Releases",
              summary: "Release docs",
              entryIds: ["kb-alpha-a1", "kb-alpha-a2"],
              children: [],
            },
          ],
        },
      ],
    }),
  );
  writeFileSync(join(root, "beta", "_digest.json"), JSON.stringify({ sections: [] }));
  return root;
}

describe("KbMirror", () => {
  const m = new KbMirror(fixture(), ["alpha"]);
  it("lists only subscribed domains with entry counts", async () => {
    expect(await m.map()).toBe("alpha (3 entries)");
  });
  it("maps top-level sections, drills into one, and puts unlisted entries in the unplaced section", async () => {
    const top = (await m.map("alpha")).split("\n");
    expect(top[0]).toBe("sec-alpha-top | Ops | Operations | 2 entries | children: sec-alpha-kid");
    expect(top[1]).toBe("sec-alpha-unplaced | Unplaced | Entries not yet in a section. | 1 entries");
    expect(await m.map("alpha", "sec-alpha-kid")).toBe(
      "sec-alpha-kid | Releases | Release docs\nentry kb-alpha-a1 | Deploy procedure | How releases go out\nentry kb-alpha-a2 | Rollout notes | Misc",
    );
    expect(await m.map("alpha", "sec-alpha-unplaced")).toContain("entry kb-alpha-a3 | Loose entry");
    expect(await m.map("alpha", "sec-nope")).toBe('Section "sec-nope" not found in alpha.');
  });
  it("reads an entry by id and returns undefined for a missing or unsubscribed one", async () => {
    expect(await m.read("kb-alpha-a1")).toContain("title: Deploy procedure");
    expect(await m.read("  kb-alpha-a1 ")).toContain("title: Deploy procedure");
    expect(await m.read("kb-alpha-zz")).toBeUndefined();
    expect(await m.read("kb-beta-b1")).toBeUndefined();
    expect(await m.map("beta")).toContain("not one of your subscribed");
  });
  it("ranks title matches over body-only matches, honours the domain arg and never returns unsubscribed domains", async () => {
    expect((await m.search("deploy")).map((e) => e.id)).toEqual(["kb-alpha-a1", "kb-alpha-a2"]);
    expect(await m.search("deploy", undefined, 1)).toHaveLength(1);
    expect(await m.search("deploy", "beta")).toEqual([]);
    expect((await m.search("deploy", "alpha")).length).toBe(2);
  });
  it("rejects traversal and malformed ids", async () => {
    for (const id of ["../x", "kb-alpha-../..", "kb-alpha-a/b", "/etc/passwd", "kb-alpha-a1/../../beta/entries/kb-beta-b1", "", "kb-alpha-" + "x".repeat(100)])
      expect(await m.read(id)).toBeUndefined();
  });
  it("resolves overlapping domain names to the longest prefix that has the entry", async () => {
    const root = mkdtempSync(join(tmpdir(), "kbo-"));
    for (const [d, id] of [
      ["a", "kb-a-one"],
      ["a-b", "kb-a-b-x"],
    ] as const) {
      mkdirSync(join(root, d, "entries"), { recursive: true });
      writeFileSync(join(root, d, "entries", `${id}.md`), `---\ntitle: ${d}\n---\nbody`);
    }
    const o = new KbMirror(root, []);
    expect(await o.read("kb-a-b-x")).toContain("title: a-b");
    expect(await o.read("kb-a-one")).toContain("title: a");
  });
  it("reports a missing or corrupt digest and a missing mirror as text, without throwing", async () => {
    const root = mkdtempSync(join(tmpdir(), "kbc-"));
    mkdirSync(join(root, "d", "entries"), { recursive: true });
    writeFileSync(join(root, "d", "entries", "kb-d-e1.md"), "---\ntitle: E\n---\nhi");
    const c = new KbMirror(root, []);
    expect(await c.map("d")).toContain("digest of d is missing or unreadable");
    writeFileSync(join(root, "d", "_digest.json"), "{not json");
    expect(await c.map("d")).toContain("sec-d-unplaced");
    expect(await new KbMirror(join(root, "nope"), []).map()).toContain("No KB mirror");
  });
  it("names a distinct cause for a miss: no mirror, domain not subscribed, entry not found", async () => {
    const root = fixture();
    const none = await new KbMirror(join(root, "nope"), []).missReason("kb-alpha-a1");
    expect(none.kind).toBe("no-mirror");
    expect(none.message).toContain(join(root, "nope"));
    const m = new KbMirror(root, ["alpha"]);
    expect((await m.missReason("kb-beta-b1")).kind).toBe("not-subscribed");
    expect((await m.missReason("kb-alpha-zzz")).kind).toBe("not-found");
    expect(m.domainOf("kb-alpha-zzz")).toBe("alpha");
    expect(m.domainOf("kb-beta-b1")).toBeUndefined();
    expect(m.domainOf("kb-alpha-x-b1")).toBeUndefined(); // domain "alpha-x" is not "alpha": exact segment, not a prefix
    expect(new KbMirror(root, []).domainOf("kb-alpha-a1")).toBeUndefined(); // no subscription list: no hub domain
  });
  it("rebuilds its cache when the digest changes", async () => {
    const root = fixture();
    const c = new KbMirror(root, ["alpha"]);
    expect(await c.map("alpha", "sec-alpha-top")).toContain("sec-alpha-kid");
    const f = join(root, "alpha", "_digest.json");
    writeFileSync(
      f,
      JSON.stringify({
        sections: [
          {
            sectionId: "sec-alpha-new",
            title: "New",
            summary: "s",
            entryIds: [],
            children: [],
          },
        ],
      }),
    );
    const future = new Date(Date.now() + 10_000);
    utimesSync(f, future, future);
    expect((await c.map("alpha")).split("\n")[0]).toBe("sec-alpha-new | New | s | 0 entries");
  });
});

describe("kb_search result text", () => {
  it("parseKbSearchHits returns the ids formatKbSearchLines wrote, even when titles hold pipes; no match gives none", () => {
    const r = [
      { id: "kb-wolfpack-Ab12", title: "A | B", summary: "x | y" },
      { id: "kb-personal-Z9", title: "T", summary: "S" },
    ];
    expect(parseKbSearchHits(formatKbSearchLines(r))).toEqual(["kb-wolfpack-Ab12", "kb-personal-Z9"]);
    expect(parseKbSearchHits(formatKbSearchLines([]))).toEqual([]);
  });
  it("parseKbSearchHits returns inside and outside hits and nothing from the note, header or section lines", () => {
    const r = [
      {
        id: "kb-alpha-a1",
        title: "A | kb-alpha-zz | B",
        summary: "s",
        section: "One | Two",
      },
      {
        id: "kb-alpha-a2",
        title: "T",
        summary: "S",
        section: "Other",
        outside: true,
      },
    ];
    const text = formatKbSearchLines(r, 'Searched section "x".');
    expect(text.split("\n")).toEqual([
      'Searched section "x".',
      "kb-alpha-a1 | A | kb-alpha-zz | B | s | One | Two",
      "Outside that section:",
      "kb-alpha-a2 | T | S | Other",
    ]);
    expect(parseKbSearchHits(text)).toEqual(["kb-alpha-a1", "kb-alpha-a2"]);
  });
});

type Section = {
  sectionId: string;
  title: string;
  entryIds?: string[];
  children?: Section[];
};

function sectionFixture(): KbMirror {
  const root = mkdtempSync(join(tmpdir(), "kbs-"));
  const sec = (x: Section): object => ({
    summary: "",
    ...x,
    entryIds: x.entryIds ?? [],
    children: (x.children ?? []).map(sec),
  });
  const domain = (d: string, sections: Section[], entries: Array<[id: string, title: string, body: string]>) => {
    mkdirSync(join(root, d, "entries"), { recursive: true });
    for (const [id, title, body] of entries) writeFileSync(join(root, d, "entries", `kb-${d}-${id}.md`), `---\ntitle: ${title}\nsummary: note\n---\n${body}\n`);
    writeFileSync(join(root, d, "_digest.json"), JSON.stringify({ sections: sections.map(sec) }));
  };
  domain(
    "alpha",
    [
      {
        sectionId: "sec-alpha-kitchen",
        title: "Kitchen  Work",
        entryIds: ["kb-alpha-k1"],
        children: [
          {
            sectionId: "sec-alpha-bread",
            title: "Bread Baking",
            entryIds: ["kb-alpha-b1"],
          },
        ],
      },
      {
        sectionId: "sec-alpha-garden",
        title: "Garden",
        entryIds: ["kb-alpha-g1", "kb-alpha-g2", "kb-alpha-g3", "kb-alpha-g4"],
      },
      {
        sectionId: "sec-alpha-tools",
        title: "Tools",
        entryIds: ["kb-alpha-t1"],
      },
      {
        sectionId: "sec-alpha-shed",
        title: "Shed",
        children: [{ sectionId: "sec-alpha-shedtools", title: "Tools" }],
      },
    ],
    [
      ["k1", "Oven care", "yeast once"],
      ["b1", "Sourdough", "yeast and flour"],
      ["g1", "Compost yeast", "heap"],
      ["g2", "Yeast spray", "leaves"],
      ["g3", "Yeast trap", "wasps"],
      ["g4", "Yeast feed", "soil"],
      ["t1", "Hammer", "nails"],
      ["u1", "Spare whisk", "whisk"],
    ],
  );
  domain(
    "beta",
    [
      {
        sectionId: "sec-beta-garden",
        title: "Garden",
        entryIds: ["kb-beta-x1"],
      },
    ],
    [["x1", "Fence", "wood"]],
  );
  domain(
    "gamma",
    [
      {
        sectionId: "sec-gamma-secret",
        title: "Secret Cellar",
        entryIds: ["kb-gamma-z1"],
      },
    ],
    [["z1", "Wine", "yeast"]],
  );
  return new KbMirror(root, ["alpha", "beta"]);
}

describe("kb_search inside a section", () => {
  const m = sectionFixture();
  const run = async (query: string, section: string, domain?: string) => {
    const r = await m.searchSection(query, section, domain);
    return formatKbSearchLines(r.hits, r.note).split("\n");
  };

  it("takes a section by id or by title ignoring case and spaces, with its subsections, and names each hit's section", async () => {
    const want = ["kb-alpha-b1 | Sourdough | note | Bread Baking"];
    expect(await run("flour", "sec-alpha-kitchen")).toEqual(want);
    expect(await run("flour", "  kitchen   WORK ")).toEqual(want);
  });
  it("takes a unique partial title and says which section it searched", async () => {
    expect(await run("flour", "baking")).toEqual([
      'Searched section "Bread Baking" (alpha, sec-alpha-bread).',
      "kb-alpha-b1 | Sourdough | note | Bread Baking",
    ]);
  });
  it("searches the Unplaced section, and shows it on ordinary results too", async () => {
    expect(await run("whisk", "unplaced")).toEqual(["kb-alpha-u1 | Spare whisk | note | Unplaced"]);
    expect(formatKbSearchLines(await m.search("whisk"))).toBe("kb-alpha-u1 | Spare whisk | note | Unplaced");
  });
  it("lists the candidates of an ambiguous name, within one domain and across two", async () => {
    expect(await run("yeast", "tools")).toEqual([
      'More than one section matches "tools"; nothing was searched. Use an id:',
      "- Tools (top level, alpha, sec-alpha-tools)",
      "- Tools (in Shed, alpha, sec-alpha-shedtools)",
    ]);
    expect(await run("yeast", "Garden")).toEqual([
      'More than one section matches "Garden"; nothing was searched. Use an id:',
      "- Garden (top level, alpha, sec-alpha-garden)",
      "- Garden (top level, beta, sec-beta-garden)",
    ]);
    expect((await run("wood", "Garden", "beta"))[0]).toBe("kb-beta-x1 | Fence | note | Garden");
  });
  it("names the closest sections for an unknown name, else the top-level ones, and never an unsubscribed domain's", async () => {
    expect(await run("yeast", "bread ovens")).toEqual([
      'No section "bread ovens". Closest sections:',
      "- Bread Baking (in Kitchen Work, alpha, sec-alpha-bread)",
    ]);
    for (const name of ["Secret Cellar", "sec-gamma-secret"]) {
      const out = (await run("yeast", name)).join("\n");
      expect(out).toContain("Top-level sections:\n- Kitchen Work (top level, alpha, sec-alpha-kitchen)");
      expect(out.split("\n").slice(1).join("\n")).not.toMatch(/gamma|Secret/);
    }
    expect((await run("yeast", "Secret Cellar", "gamma")).join("\n")).toBe("No matching entries.");
  });
  it("adds at most 3 clearly better matches from outside, after the inside ones", async () => {
    const out = await run("yeast", "Kitchen Work");
    expect(out.slice(0, 3)).toEqual([
      "kb-alpha-b1 | Sourdough | note | Bread Baking",
      "kb-alpha-k1 | Oven care | note | Kitchen Work",
      "Outside that section:",
    ]);
    expect(out.slice(3).map((l) => l.split(" | ")[0])).toEqual(["kb-alpha-g1", "kb-alpha-g2", "kb-alpha-g3"]);
  });
  it("adds nothing from outside when it is not clearly better", async () => {
    expect((await run("yeast", "Garden", "alpha")).filter((l) => !l.startsWith("kb-alpha-g"))).toEqual([]);
  });
  it("says so when nothing inside matches and shows the best outside ones", async () => {
    expect(await run("nails", "Garden", "alpha")).toEqual([
      'No matching entries in section "Garden".',
      "Outside that section:",
      "kb-alpha-t1 | Hammer | note | Tools",
    ]);
  });
});

function foldedFixture(): KbMirror {
  const root = mkdtempSync(join(tmpdir(), "kbf-"));
  mkdirSync(join(root, "alpha", "entries"), { recursive: true });
  writeFileSync(join(root, "alpha", "entries", "kb-alpha-o1.md"), "---\ntitle: Orchard\nsummary: note\n---\nplum\n");
  const sec = (sectionId: string, title: string, folded: string, entryIds: string[] = []) => ({
    sectionId,
    title,
    summary: folded && `About it (includes 2 sub-sections: ${folded})`,
    entryIds,
    children: [],
  });
  const sections = [
    sec("sec-alpha-fruit", "Fruit", "Pruning, Grafting and Budding, Cider Press", ["kb-alpha-o1"]),
    sec("sec-alpha-roots", "Roots", "Cider Press Repair, Carrots"),
    sec("sec-alpha-health", "Hive Care and Health", ""),
    sec("sec-alpha-gym", "Rowing and Lifting", ""),
    ...Array.from({ length: 12 }, (_, i) => sec(`sec-alpha-bin${i}`, `Bin ${i}`, "")),
  ];
  writeFileSync(join(root, "alpha", "_digest.json"), JSON.stringify({ sections }));
  return new KbMirror(root, []);
}

describe("kb_search section names", () => {
  const m = foldedFixture();
  const run = async (section: string) => {
    const r = await m.searchSection("plum", section);
    return formatKbSearchLines(r.hits, r.note).split("\n");
  };

  it("finds a subsection folded into its parent, exact before partial, and says so", async () => {
    for (const name of ["cider press", "Grafting and Budding", "budd"]) {
      expect(await run(name)).toEqual([
        `Searched section "Fruit" (alpha, sec-alpha-fruit): "${name}" is part of that section.`,
        "kb-alpha-o1 | Orchard | note | Fruit",
      ]);
    }
    expect(await run("cider")).toEqual([
      'More than one section matches "cider"; nothing was searched. Use an id:',
      "- Fruit (top level, alpha, sec-alpha-fruit)",
      "- Roots (top level, alpha, sec-alpha-roots)",
    ]);
  });
  it("suggests by telling words only, and the parent of a folded name", async () => {
    expect(await run("Hive Operations and Health")).toEqual([
      'No section "Hive Operations and Health". Closest sections:',
      "- Hive Care and Health (top level, alpha, sec-alpha-health)",
    ]);
    expect(await run("grafting knives")).toEqual(['No section "grafting knives". Closest sections:', "- Fruit (top level, alpha, sec-alpha-fruit)"]);
  });
  it("caps a long list of candidates", async () => {
    const out = await run("bin");
    expect(out).toHaveLength(12);
    expect(out.at(-1)).toBe("and 2 more");
  });
});

describe("kbDomainsRoot", () => {
  it("resolves both KB_BASE forms to the domains dir", () => {
    expect(kbDomainsRoot("/m/kb-mirror")).toBe("/m/kb-mirror/domains");
    expect(kbDomainsRoot("/m/kb-mirror/")).toBe("/m/kb-mirror/domains");
    expect(kbDomainsRoot("/m/kb-mirror/domains")).toBe("/m/kb-mirror/domains");
    expect(kbDomainsRoot("")).toBe("");
  });
  it("lists only real domains when the base has stale sibling copies", async () => {
    const base = mkdtempSync(join(tmpdir(), "kbb-"));
    mkdirSync(join(base, "domains", "wolfpack", "entries"), {
      recursive: true,
    });
    mkdirSync(join(base, "wolfpack", "entries"), { recursive: true });
    mkdirSync(join(base, "personal", "entries"), { recursive: true });
    expect(await new KbMirror(kbDomainsRoot(base), []).domains()).toEqual(["wolfpack"]);
  });
});
