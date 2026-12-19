import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkCompactFilesPort } from "./work-compact-files.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

describe("work-compact files port", () => {
  it("replace writes the exact text (creating the parent) and leaves no temp file; copy and remove work; remove of a missing file is quiet", () => {
    const d = mkdtempSync(join(tmpdir(), "hubd-wcf-"));
    tmp.push(d);
    const p = createWorkCompactFilesPort();
    const f = join(d, "sub", "a.jsonl");
    p.replace(f, "x\n");
    expect(readFileSync(f, "utf8")).toBe("x\n");
    expect(readdirSync(join(d, "sub"))).toEqual(["a.jsonl"]);
    p.ensureDir(join(d, "bk", "deep"));
    p.copy(f, join(d, "bk", "deep", "b"));
    expect(p.readText(join(d, "bk", "deep", "b"))).toBe("x\n");
    expect(p.exists(f)).toBe(true);
    p.remove(f);
    p.remove(f);
    expect(existsSync(f)).toBe(false);
    writeFileSync(join(d, "u"), "");
    expect(() => p.readText(join(d, "none"))).toThrow();
  });
});
