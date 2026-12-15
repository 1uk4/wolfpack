import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KbMirror } from "./kb-mirror.js";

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
  writeFileSync(join(root, "alpha", "_digest.json"), JSON.stringify({ sections: [
    { sectionId: "sec-alpha-top", title: "Ops", summary: "Operations", entryIds: [], children: [{ sectionId: "sec-alpha-kid", title: "Releases", summary: "Release docs", entryIds: ["kb-alpha-a1", "kb-alpha-a2"], children: [] }] },
  ] }));
  writeFileSync(join(root, "beta", "_digest.json"), JSON.stringify({ sections: [] }));
  return root;
}

describe("KbMirror", () => {
  const m = new KbMirror(fixture(), ["alpha"]);
  it("lists only subscribed domains with entry counts", () => {
    expect(m.map()).toBe("alpha (3 entries)");
  });
  it("maps top-level sections, drills into one, and puts unlisted entries in the unplaced section", () => {
    const top = m.map("alpha").split("\n");
    expect(top[0]).toBe("sec-alpha-top | Ops | Operations | 2 entries | children: sec-alpha-kid");
    expect(top[1]).toBe("sec-alpha-unplaced | Unplaced | Entries not yet in a section. | 1 entries");
    expect(m.map("alpha", "sec-alpha-kid")).toBe(
      "sec-alpha-kid | Releases | Release docs\nentry kb-alpha-a1 | Deploy procedure | How releases go out\nentry kb-alpha-a2 | Rollout notes | Misc",
    );
    expect(m.map("alpha", "sec-alpha-unplaced")).toContain("entry kb-alpha-a3 | Loose entry");
  });
  it("reads an entry by id and returns undefined for a missing or unsubscribed one", () => {
    expect(m.read("kb-alpha-a1")).toContain("title: Deploy procedure");
    expect(m.read("kb-alpha-zz")).toBeUndefined();
    expect(m.read("kb-beta-b1")).toBeUndefined();
    expect(m.map("beta")).toContain("Unknown domain");
  });
  it("ranks title matches over body-only matches and never returns unsubscribed domains", () => {
    expect(m.search("deploy").map((e) => e.id)).toEqual(["kb-alpha-a1", "kb-alpha-a2"]);
    expect(m.search("deploy", undefined, 1)).toHaveLength(1);
    expect(m.search("deploy", "beta")).toEqual([]);
  });
});
