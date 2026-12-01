import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { entriesDir, type KbRoots } from "../shared/index.js";
import { buildFlatKb, writeFlatEntry } from "./flat-fixture.js";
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
});
