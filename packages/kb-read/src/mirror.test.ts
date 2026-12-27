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
          children: [{ sectionId: "sec-alpha-kid", title: "Releases", summary: "Release docs", entryIds: ["kb-alpha-a1", "kb-alpha-a2"], children: [] }],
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
    writeFileSync(f, JSON.stringify({ sections: [{ sectionId: "sec-alpha-new", title: "New", summary: "s", entryIds: [], children: [] }] }));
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
    mkdirSync(join(base, "domains", "wolfpack", "entries"), { recursive: true });
    mkdirSync(join(base, "wolfpack", "entries"), { recursive: true });
    mkdirSync(join(base, "personal", "entries"), { recursive: true });
    expect(await new KbMirror(kbDomainsRoot(base), []).domains()).toEqual(["wolfpack"]);
  });
});
