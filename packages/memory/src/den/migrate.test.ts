import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { denLayout } from "./layout.js";
import { applyMigration, WolfLiveError, workspaceOfWorkId } from "./migrate.js";
import { observationIds } from "../pool/observation-id.js";

let den: string;
beforeEach(() => { den = mkdtempSync(join(tmpdir(), "migrate-")); });
afterEach(() => { rmSync(den, { recursive: true, force: true }); });

const topic = (id: string, fm: string) => `---\nid: ${id}\ntitle: ${id}\nsummary: s\n${fm}---\n\nBody of ${id}.\n`;
const poolFile = () => join(den, ".memory", "pool", "observations.jsonl");
const obs = [
  { timestamp: "2026-11-01T00:00:00Z", content: "a", tokenCount: 1, work: "work-wolfpack-Aaa1111" },
  { timestamp: "2026-11-01T00:01:00Z", content: "b", tokenCount: 1, work: "work-wolfpack-Zzz9999" },
  { timestamp: "2026-11-01T00:02:00Z", content: "c", tokenCount: 1, work: "work-wolfpack-Ccc3333", feature: "work-wolfpack-Ddd4444" },
  { timestamp: "2026-11-01T00:03:00Z", content: "d", tokenCount: 1 },
];
const topics: Record<string, string> = {
  "t-work": topic("t-work", "work: work-wolfpack-Aaa1111\n"),
  "t-feature": topic("t-feature", "feature: work-wolfpack-Aaa1111\n"),
  "t-lost": topic("t-lost", "work: work-wolfpack-Zzz9999\n"),
  "t-pack": topic("t-pack", "domain: pack\n"),
  "t-domain": topic("t-domain", "domain: plaindomain\n"),
  "t-plain": topic("t-plain", ""),
};
function seed() {
  mkdirSync(join(den, "memory", "topics"), { recursive: true });
  for (const [id, text] of Object.entries(topics)) writeFileSync(join(den, "memory", "topics", `${id}.md`), text);
  mkdirSync(join(den, ".memory", "pool"), { recursive: true });
  writeFileSync(poolFile(), obs.map((o) => JSON.stringify(o)).join("\n") + "\n");
}
// Ccc3333 resolves to a name that is not a valid workspace; Ddd4444 (feature of the third line) is unknown.
const resolveWorkspace = async (id: string) => (id === "work-wolfpack-Aaa1111" ? "alpha" : id === "work-wolfpack-Ccc3333" ? "bad/name" : undefined);
const opts = (extra = {}) => ({ isLive: async () => false, resolveWorkspace, now: () => new Date("2026-12-03T10:00:00.000Z"), ...extra });
function hashTree(dir: string): string {
  const h = createHash("sha1");
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) { h.update(`d:${p}`); walk(p); } else h.update(`f:${p}:${readFileSync(p, "utf-8")}`);
    }
  };
  walk(dir);
  return h.digest("hex");
}
const read = (...p: string[]) => readFileSync(join(den, ...p), "utf-8");

describe("workspaceOfWorkId", () => {
  it("answers the item's domain, as a focus does, and nothing for a malformed id", async () => {
    expect(await workspaceOfWorkId("work-wolfpack-Aaa1111")).toBe("wolfpack");
    expect(await workspaceOfWorkId("work-acme2-Zz09aB1")).toBe("acme2");
    expect(await workspaceOfWorkId("Aaa1111")).toBeUndefined();
    expect(await workspaceOfWorkId("work-wolfpack")).toBeUndefined();
    expect(await workspaceOfWorkId("kb-wolfpack-Aaa1111")).toBeUndefined();
  });
});

describe("applyMigration", () => {
  it("dry run changes nothing and returns the full plan", async () => {
    seed();
    const before = hashTree(den);
    const r = await applyMigration(den, opts({ dryRun: true }));
    expect(hashTree(den)).toBe(before);
    expect(r.plan.topics.find((t) => t.id === "t-work")?.place).toBe("workspace:alpha");
    expect(r.plan.poolLinesToStamp).toBe(1);
    expect([...r.plan.unresolvedItems].sort()).toEqual(["work-wolfpack-Ccc3333", "work-wolfpack-Ddd4444", "work-wolfpack-Zzz9999"]);
  });

  it("places topics: resolved workspace, unresolved or invalid to inbox, pack, plain domain to inbox", async () => {
    seed();
    await applyMigration(den, opts());
    expect(denLayout(den)).toBe("focus");
    expect(read("alpha", "topics", "t-work.md")).toContain("place: workspace:alpha");
    expect(read("alpha", "topics", "t-feature.md")).toContain("place: workspace:alpha");
    expect(read("alpha", "topics", "t-work.md")).toContain("Body of t-work.");
    expect(read("inbox", "t-lost.md")).toContain("place: inbox");
    expect(read("inbox", "t-domain.md")).toContain("place: inbox");
    expect(read("inbox", "t-plain.md")).toContain("place: inbox");
    expect(read("pack", "topics", "t-pack.md")).toContain("place: pack");
    expect(existsSync(join(den, "memory", "topics", "t-work.md"))).toBe(false);
    expect(existsSync(join(den, "plaindomain"))).toBe(false);
  });

  it("keeps every observation id and stamps focus only where the item resolves", async () => {
    seed();
    const idsBefore = observationIds(obs);
    await applyMigration(den, opts());
    const lines = read(".memory", "pool", "observations.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(observationIds(lines)).toEqual(idsBefore);
    expect(lines.map((l) => l.focus)).toEqual([{ workspace: "alpha", itemId: "work-wolfpack-Aaa1111" }, undefined, undefined, undefined]);
  });

  it("a second apply changes nothing", async () => {
    seed();
    await applyMigration(den, opts());
    const before = hashTree(den);
    const r = await applyMigration(den, opts());
    expect(r.applied).toBe(false);
    expect(hashTree(den)).toBe(before);
  });

  it("refuses a live wolf and writes nothing", async () => {
    seed();
    const before = hashTree(den);
    await expect(applyMigration(den, opts({ isLive: async () => true }))).rejects.toBeInstanceOf(WolfLiveError);
    expect(hashTree(den)).toBe(before);
  });

  it("backs up topics and pool as they were", async () => {
    seed();
    const poolBefore = read(".memory", "pool", "observations.jsonl");
    await applyMigration(den, opts());
    const dir = join(den, ".memory", "backup");
    const [name] = readdirSync(dir);
    expect(name).toMatch(/^migrate-/);
    expect(readFileSync(join(dir, name!, "topics", "t-work.md"), "utf-8")).toBe(topics["t-work"]);
    expect(readFileSync(join(dir, name!, "observations.jsonl"), "utf-8")).toBe(poolBefore);
  });

  it("an interrupted run stays legacy and a rerun completes it", async () => {
    seed();
    let n = 0;
    await expect(applyMigration(den, opts({ now: () => { if (++n > 1) throw new Error("crash"); return new Date("2026-12-03T10:00:00.000Z"); } }))).rejects.toThrow("crash");
    expect(denLayout(den)).toBe("legacy");
    expect(existsSync(join(den, "memory", "topics", "t-work.md"))).toBe(true);
    await applyMigration(den, opts());
    expect(denLayout(den)).toBe("focus");
    expect(existsSync(join(den, "memory", "topics", "t-work.md"))).toBe(false);
    expect(read("alpha", "topics", "t-work.md").match(/place:/g)).toHaveLength(1);
    expect(read(".memory", "pool", "observations.jsonl").split("\n").filter(Boolean)).toHaveLength(4);
  });

  it("a topic rewritten between its copy and its removal is recopied, never deleted", async () => {
    seed();
    const newer = topic("t-work", "work: work-wolfpack-Aaa1111\n").replace("Body of", "NEWER body of");
    const r = await applyMigration(den, opts({
      beforeRemove: async () => { writeFileSync(join(den, "memory", "topics", "t-work.md"), newer); },
    }));
    expect(r.recopied).toEqual(["t-work.md"]);
    expect(read("alpha", "topics", "t-work.md")).toContain("NEWER body of t-work");
    expect(existsSync(join(den, "memory", "topics", "t-work.md"))).toBe(false);
    expect(existsSync(join(den, "memory", "topics", "t-plain.md"))).toBe(false);
  });

  it("a crash after the marker leaves legacy copies that a rerun removes once their copy is verified", async () => {
    seed();
    await expect(applyMigration(den, opts({ beforeRemove: async () => { throw new Error("crash"); } }))).rejects.toThrow("crash");
    expect(denLayout(den)).toBe("focus");
    expect(existsSync(join(den, "memory", "topics", "t-work.md"))).toBe(true);
    writeFileSync(join(den, "memory", "topics", "t-stray.md"), topic("t-stray", "")); // no verified copy: stays
    const r = await applyMigration(den, opts());
    expect(r.applied).toBe(false);
    expect(r.leftover).toEqual(["t-stray.md"]); // reported, not removed
    expect(readdirSync(join(den, "memory", "topics"))).toEqual(["t-stray.md"]);
    expect(read("alpha", "topics", "t-work.md").match(/place:/g)).toHaveLength(1);
  });
});
