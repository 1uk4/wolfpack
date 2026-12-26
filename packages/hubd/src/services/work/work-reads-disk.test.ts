import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hubRoots } from "../../ports/layout.js";
import { workEpoch } from "./work-reads.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const rig = () => {
  const dir = mkdtempSync(join(tmpdir(), "hubd-epoch-"));
  tmp.push(dir);
  const roots = hubRoots(dir);
  mkdirSync(roots.denLocal, { recursive: true });
  return { roots, file: join(roots.denLocal, "work-epoch") };
};

describe("work epoch file", () => {
  it("a missing file gets a fresh 8-hex epoch written as '<epoch>\\n', no tmp left", () => {
    const { roots, file } = rig();
    const e = workEpoch(roots);
    expect(e).toMatch(/^[0-9a-f]{8}$/);
    expect(readFileSync(file, "utf8")).toBe(`${e}\n`);
    expect(readdirSync(roots.denLocal).filter((n) => n.startsWith("work-epoch"))).toEqual(["work-epoch"]);
  });

  it("a hand-written epoch file (no newline, padded) loads unchanged", () => {
    const { roots, file } = rig();
    writeFileSync(file, "  0a1b2c3d");
    expect(workEpoch(roots)).toBe("0a1b2c3d");
    expect(readFileSync(file, "utf8")).toBe("  0a1b2c3d");
  });

  it("a corrupt epoch file is replaced by a fresh epoch", () => {
    const { roots, file } = rig();
    writeFileSync(file, "not-an-epoch\n");
    const e = workEpoch(roots);
    expect(e).not.toBe("not-an-epoch");
    expect(readFileSync(file, "utf8")).toBe(`${e}\n`);
  });
});
