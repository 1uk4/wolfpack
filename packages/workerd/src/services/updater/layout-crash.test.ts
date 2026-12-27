// wolfpack-test: no-cache
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const crash = vi.hoisted(() => ({ onRename: 0 }));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  let n = 0;
  return {
    ...real,
    renameSync: (a: string, b: string) => {
      if (crash.onRename && ++n === crash.onRename) throw new Error("simulated crash");
      real.renameSync(a, b);
    },
  };
});
const { convertIfPlain, repairLayout } = await import("./layout.js");

let root = "";
beforeEach(() => void (root = mkdtempSync(path.join(tmpdir(), "layout-crash-"))));
afterEach(() => {
  crash.onRename = 0;
  rmSync(root, { recursive: true, force: true });
});

describe("first-run conversion", () => {
  it("a crash between its two renames leaves a verified version that repairLayout points the link at", () => {
    mkdirSync(path.join(root, "wolfpack"));
    writeFileSync(path.join(root, "wolfpack", "versions.json"), JSON.stringify({ version: "1.0.0" }));
    crash.onRename = 2; // the second rename (tmp link over wolfpack) never happens
    expect(() => convertIfPlain(root, "initial")).toThrow("simulated crash");
    expect(existsSync(path.join(root, "wolfpack"))).toBe(false);
    expect(repairLayout(root)).toBe("1.0.0");
    expect(readlinkSync(path.join(root, "wolfpack"))).toBe(path.join("versions", "1.0.0"));
  });
});
