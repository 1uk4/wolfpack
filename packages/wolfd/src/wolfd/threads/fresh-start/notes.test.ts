import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addNotes, notesPath, sideNotesPath } from "./notes.js";

let den: string;
beforeEach(() => (den = mkdtempSync(join(tmpdir(), "fresh-notes-"))));
afterEach(() => rmSync(den, { recursive: true, force: true }));

const add = (pressId: string, text: string) => {
  const side = sideNotesPath(den, "w/home", pressId);
  mkdirSync(dirname(side), { recursive: true });
  writeFileSync(side, text);
  addNotes(den, "w/home", pressId);
};
const notes = () => readFileSync(notesPath(den, "w/home"), "utf8");

describe("fresh start notes", () => {
  it("keeps the newest section first and replaces the section of a repeated press", () => {
    add("p1", "## one");
    add("p2", "## two, first try");
    add("p2", "## two");
    expect(notes()).toBe("<!-- fresh-start p2 -->\n## two\n\n<!-- fresh-start p1 -->\n## one\n\n");
  });

  it("drops whole oldest sections above 256 KB", () => {
    add("p1", `## one ${"a".repeat(100_000)}`);
    add("p2", `## two ${"b".repeat(100_000)}`);
    add("p3", `## three ${"c".repeat(100_000)}`);
    expect(notes()).toContain("## three");
    expect(notes()).toContain(`## two ${"b".repeat(100_000)}`);
    expect(notes()).not.toContain("## one");
  });

  it("cuts one section that is too large on its own", () => {
    add("p1", "é".repeat(200_000));
    expect(Buffer.byteLength(notes())).toBeLessThanOrEqual(262_144);
    expect(notes().endsWith("é\n(cut)\n")).toBe(true);
  });

  it("throws when the notes cannot be read, instead of writing over them", () => {
    add("p1", "## one");
    chmodSync(notesPath(den, "w/home"), 0o000);
    expect(() => add("p2", "## two")).toThrow(/EACCES/);
    chmodSync(notesPath(den, "w/home"), 0o600);
    expect(notes()).toBe("<!-- fresh-start p1 -->\n## one\n\n");
  });
});
