import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { entriesDir, type KbRoots } from "../shared/index.js";
import { buildFlatKb, writeFlatEntry } from "./flat-fixture.js";
import { sectionsFile } from "../store/index.js";
import { readEntryCached } from "../store/index.js";

vi.mock("../store/index.js", async (orig) => {
  const m = await orig<typeof import("../store/index.js")>();
  return { ...m, readEntryCached: vi.fn(m.readEntryCached) };
});
import { stripSectionLines, STRIP_BACKUP_DIR, STRIP_MARKER } from "./sweep-strip.js";
import { defaultSweepWriter, type SweepWriter } from "./sweep-writer.js";

// The idle-tick strip: removes the one `section:` frontmatter line from entries once every entry is listed in _sections.json.
describe("strip the section: line", () => {
  let base: string;
  let roots: KbRoots;
  let notes: string[];
  const file = (id: string) => join(entriesDir(roots, "wp"), `${id}.md`);
  const text = (id: string) => readFileSync(file(id), "utf8");
  const run = (writer: Pick<SweepWriter, "patchEntry" | "gitCommit"> = defaultSweepWriter, now = () => "2026-12-01T00-00-00Z") =>
    stripSectionLines({ roots, writer, notify: (m) => notes.push(m), now });
  const backups = () => (existsSync(join(roots.denLocal, STRIP_BACKUP_DIR)) ? readdirSync(join(roots.denLocal, STRIP_BACKUP_DIR)).sort() : []);

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "kb-strip-"));
    roots = { kbBase: join(base, "base"), opsRoot: join(base, "ops"), denLocal: join(base, "den") };
    notes = [];
    buildFlatKb(roots, { domain: "wp", sections: [{ id: "sec-wp-aaaaaa", entries: ["e-00", "e-01", "e-02"] }] });
    for (const id of ["e-00", "e-01"]) writeFlatEntry(roots, "wp", { id, body: "line one\nsection: in the body stays\n", extra: ["tags: a"] }, "sec-wp-aaaaaa");
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("removes exactly the one section: line, backs the file up first and logs one summary line", async () => {
    const before = text("e-00");
    expect(await run()).toBe(2);
    expect(text("e-00")).toBe(before.replace("section: sec-wp-aaaaaa\n", ""));
    expect(text("e-00")).toContain("section: in the body stays");
    expect(text("e-02")).not.toMatch(/^section:/m);
    const [dir] = backups();
    expect(dir).toBe("2026-12-01T00-00-00Z");
    const bdir = join(roots.denLocal, STRIP_BACKUP_DIR, dir);
    expect(readdirSync(bdir).sort()).toEqual([STRIP_MARKER, "wp__e-00.md", "wp__e-01.md"]);
    expect(readFileSync(join(bdir, "wp__e-00.md"), "utf8")).toBe(before);
    expect(notes).toEqual([`sweep: stripped the section: line from 2 entries (backup: ${bdir})`]);
  });

  it("a second run changes nothing and makes no backup", async () => {
    await run();
    notes.length = 0;
    expect(await run(defaultSweepWriter, () => "2026-12-01T00-00-01Z")).toBe(0);
    expect(backups()).toEqual(["2026-12-01T00-00-00Z"]);
    expect(notes).toEqual([]);
  });

  it("touches nothing while an entry is listed in no section", async () => {
    writeFlatEntry(roots, "wp", "loose");
    const before = text("e-00");
    expect(await run()).toBe(0);
    expect(text("e-00")).toBe(before);
    expect(backups()).toEqual([]);
  });

  it("restores the original and stops the pass when the written file is not the original minus the line", async () => {
    const before = [text("e-00"), text("e-01")];
    const bad: Pick<SweepWriter, "patchEntry" | "gitCommit"> = {
      gitCommit: defaultSweepWriter.gitCommit,
      patchEntry: (r, d, id, content) => defaultSweepWriter.patchEntry(r, d, id, content.includes("sec-wp-aaaaaa") ? content : content + "garbage\n"),
    };
    expect(await run(bad)).toBe(0);
    expect([text("e-00"), text("e-01")]).toEqual(before);
    expect(notes.some((n) => n.includes("strip stopped"))).toBe(true);
    expect(notes.some((n) => n.includes("stripped the section: line from"))).toBe(false);
  });

  it("uses a -N suffix when the backup directory name is taken", async () => {
    mkdirSync(join(roots.denLocal, STRIP_BACKUP_DIR, "2026-12-01T00-00-00Z"), { recursive: true });
    writeFileSync(join(roots.denLocal, STRIP_BACKUP_DIR, "2026-12-01T00-00-00Z", "keep"), "x");
    await run();
    expect(backups()).toEqual(["2026-12-01T00-00-00Z", "2026-12-01T00-00-00Z-1"]);
    expect(existsSync(join(roots.denLocal, STRIP_BACKUP_DIR, "2026-12-01T00-00-00Z-1", STRIP_MARKER))).toBe(true);
    expect(readdirSync(join(roots.denLocal, STRIP_BACKUP_DIR, "2026-12-01T00-00-00Z"))).toEqual(["keep"]);
  });

  // Files the strip cannot rewrite safely must not fill the per-tick chunk and starve the strippable ones.
  const rawEntry = (id: string, fm: string) => writeFileSync(file(id), `---\nid: ${id}\ntitle: ${id}\ndomain: wp\nsummary: s\n${fm}---\nbody\n`);
  const addListed = (ids: string[]) => {
    const f = sectionsFile(roots);
    const secs = JSON.parse(readFileSync(f, "utf8"));
    secs[0].entryIds = [...secs[0].entryIds, ...ids].sort();
    writeFileSync(f, JSON.stringify(secs));
  };

  it("20 unstrippable files (2 section lines, multi-line value) do not block a strippable one, and each is warned about once", async () => {
    const bad = Array.from({ length: 20 }, (_, i) => `a-bad-${String(i).padStart(2, "0")}`);
    for (const [i, id] of bad.entries()) rawEntry(id, i % 2 ? "section: a\nsection: b\n" : "section: >\n  sec-wp-aaaaaa\n");
    addListed(bad);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(await run()).toBe(2); // e-00, e-01 stripped although 20 earlier ids cannot be
      expect(text("a-bad-00")).toContain("section: >");
      await run(defaultSweepWriter, () => "2026-12-01T00-00-01Z");
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.filter((l) => l.includes("a-bad-00"))).toHaveLength(1);
      expect(lines).toHaveLength(20);
    } finally { warn.mockRestore(); }
  });

  it("strips a CRLF file and a file with a byte-order mark", async () => {
    rawEntry("crlf", "section: sec-wp-aaaaaa\n");
    writeFileSync(file("crlf"), readFileSync(file("crlf"), "utf8").replace(/\n/g, "\r\n"));
    rawEntry("bom", "section: sec-wp-aaaaaa\n");
    writeFileSync(file("bom"), "\uFEFF" + readFileSync(file("bom"), "utf8"));
    addListed(["crlf", "bom"]);
    await run();
    expect(text("crlf")).toBe("---\r\nid: crlf\r\ntitle: crlf\r\ndomain: wp\r\nsummary: s\r\n---\r\nbody\r\n");
    expect(text("bom")).not.toMatch(/section:/);
  });

  it("a settled domain costs no entry read on later ticks, and is looked at again when an entry file is added", async () => {
    await run(); // strips e-00, e-01
    await run(defaultSweepWriter, () => "2026-12-01T00-00-01Z"); // finds nothing left: settled
    vi.mocked(readEntryCached).mockClear();
    expect(await run(defaultSweepWriter, () => "2026-12-01T00-00-02Z")).toBe(0);
    expect(readEntryCached).not.toHaveBeenCalled();
    writeFlatEntry(roots, "wp", { id: "e-03" }, "sec-wp-aaaaaa");
    addListed(["e-03"]);
    expect(await run(defaultSweepWriter, () => "2026-12-01T00-00-03Z")).toBe(1);
  });

  it("a patch that throws is reported with the entry id and the backup dir, and the entries already stripped are kept", async () => {
    let n = 0;
    const flaky: Pick<SweepWriter, "patchEntry" | "gitCommit"> = {
      gitCommit: defaultSweepWriter.gitCommit,
      patchEntry: (r, d, id, c) => { if (++n === 2) throw new Error("stale write: changed"); return defaultSweepWriter.patchEntry(r, d, id, c); },
    };
    expect(await run(flaky)).toBe(1);
    const bdir = join(roots.denLocal, STRIP_BACKUP_DIR, "2026-12-01T00-00-00Z");
    expect(notes).toContain(`sweep: strip stopped: wp/e-01 could not be written (stale write: changed); its original is in ${bdir}`);
    expect(text("e-01")).toMatch(/^section:/m);
    expect(readFileSync(join(bdir, "wp__e-01.md"), "utf8")).toBe(text("e-01"));
  });
});
