/** Startup digest refresh: a _digest.json that lists a section or entry the hub no longer has is re-rendered; a fresh one is not touched (work-wolfpack-tykEfqy). */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeSections } from "@wolfpack/kb-curate/librarian";
import { refreshStaleDigests } from "./kb-digest-refresh.js";
import { hubRoots } from "../../ports/layout.js";
import { writeTestPack } from "../../testing/fixture.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sec = (id: string) =>
  ({
    id,
    domain: "alpha",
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
const entry = `---\nid: kb-alpha-aaaaaaa\ntitle: "T"\ndomain: alpha\nsection: sec-alpha-real001\n---\n\n# T\n\nBody.\n`;
const digestSec = (sectionId: string, entryIds: string[]) => ({ sectionId, title: sectionId, summary: "s", currency: "live", entryIds, children: [] });

function setup(sections: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-digest-"));
  dirs.push(dir);
  const roots = hubRoots(dir);
  const d = join(roots.kbBase, "domains", "alpha");
  mkdirSync(join(d, "entries"), { recursive: true });
  writeTestPack(dir, { alpha: { label: "Alpha" } });
  writeFileSync(join(d, "entries", "kb-alpha-aaaaaaa.md"), entry);
  writeSections(roots, [sec("sec-alpha-real001")]);
  const file = join(d, "_digest.json");
  writeFileSync(file, JSON.stringify({ domain: "alpha", generated: "2026-01-01T00:00:00.000Z", sections }));
  const old = new Date("2026-01-01T00:00:00Z");
  utimesSync(file, old, old);
  return { roots, file };
}

describe("refreshStaleDigests", () => {
  it("re-renders a digest that lists a section the hub no longer has", async () => {
    const s = setup([digestSec("sec-alpha-real001", ["kb-alpha-aaaaaaa"]), digestSec("sec-alpha-delivered", [])]);
    const n = await refreshStaleDigests(s.roots, (fn) => Promise.resolve(fn()));
    expect(n).toBe(1);
    const ids = (JSON.parse(readFileSync(s.file, "utf-8")).sections as { sectionId: string }[]).map((x) => x.sectionId);
    expect(ids).toEqual(["sec-alpha-real001"]);
  });

  it("re-renders a digest that lists an entry whose file is gone", async () => {
    const s = setup([digestSec("sec-alpha-real001", ["kb-alpha-aaaaaaa", "kb-alpha-gone000"])]);
    expect(await refreshStaleDigests(s.roots, (fn) => Promise.resolve(fn()))).toBe(1);
    const secs = JSON.parse(readFileSync(s.file, "utf-8")).sections as { entryIds: string[] }[];
    expect(secs.flatMap((x) => x.entryIds)).not.toContain("kb-alpha-gone000");
  });

  it("does not count a domain whose render never ran (the writer is closing)", async () => {
    const s = setup([digestSec("sec-alpha-real001", ["kb-alpha-aaaaaaa"]), digestSec("sec-alpha-delivered", [])]);
    expect(await refreshStaleDigests(s.roots, () => Promise.resolve(undefined))).toBe(0);
  });

  it("re-renders a digest when an entry moved between two sections that both still exist", async () => {
    const s = setup([digestSec("sec-alpha-real001", ["kb-alpha-aaaaaaa"]), digestSec("sec-alpha-real002", [])]);
    writeSections(s.roots, [
      { ...sec("sec-alpha-real001"), entryIds: [] },
      { ...sec("sec-alpha-real002"), entryIds: ["kb-alpha-aaaaaaa"] },
    ] as never);
    expect(await refreshStaleDigests(s.roots, (fn) => Promise.resolve(fn()))).toBe(1);
    const secs = JSON.parse(readFileSync(s.file, "utf-8")).sections as { sectionId: string; entryIds: string[] }[];
    expect(secs.find((x) => x.entryIds.includes("kb-alpha-aaaaaaa"))?.sectionId).toBe("sec-alpha-real002");
  });

  it("leaves a digest that matches the hub untouched", async () => {
    const s = setup([digestSec("sec-alpha-real001", ["kb-alpha-aaaaaaa"])]);
    const before = statSync(s.file).mtimeMs;
    expect(await refreshStaleDigests(s.roots, (fn) => Promise.resolve(fn()))).toBe(0);
    expect(statSync(s.file).mtimeMs).toBe(before);
  });
});
