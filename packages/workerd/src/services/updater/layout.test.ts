// wolfpack-test: no-cache
import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convertIfPlain, markVerified, prune, repairLayout } from "./layout.js";

let root = "";
beforeEach(() => void (root = mkdtempSync(path.join(tmpdir(), "layout-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));
const ver = (v: string, verified = true) => {
  mkdirSync(path.join(root, "versions", v), { recursive: true });
  if (verified) markVerified(path.join(root, "versions", v));
};
const link = (name: string, v: string) => symlinkSync(path.join("versions", v), path.join(root, name));

describe("layout", () => {
  it("converts a plain wolfpack dir into versions/<v> with the symlink and a verified marker", () => {
    mkdirSync(path.join(root, "wolfpack"));
    writeFileSync(path.join(root, "wolfpack", "versions.json"), JSON.stringify({ version: "1.0.0" }));
    expect(convertIfPlain(root, "initial")).toBe("1.0.0");
    expect(readlinkSync(path.join(root, "wolfpack"))).toBe(path.join("versions", "1.0.0"));
    expect(readdirSync(path.join(root, "versions", "1.0.0"))).toContain(".verified");
    expect(readdirSync(root).filter((n) => n.endsWith(".convert"))).toEqual([]);
  });

  it("repairs a missing wolfpack link (a crash inside the conversion) to the newest verified version", () => {
    ver("1.0.0");
    ver("1.2.0");
    ver("1.3.0", false); // never verified: not a candidate
    expect(repairLayout(root)).toBe("1.2.0");
    expect(readlinkSync(path.join(root, "wolfpack"))).toBe(path.join("versions", "1.2.0"));
    expect(repairLayout(root)).toBeNull(); // healthy now
  });

  it("repairs a dangling link", () => {
    ver("1.0.0");
    link("wolfpack", "0.9.0");
    expect(repairLayout(root)).toBe("1.0.0");
    expect(lstatSync(path.join(root, "wolfpack")).isSymbolicLink()).toBe(true);
  });

  it("prune keeps current, previous and one more, skips dot-names, and removes old stage dirs", () => {
    for (const v of ["1.0.0", "1.1.0", "1.2.0", "1.3.0", "1.4.0"]) ver(v);
    mkdirSync(path.join(root, "versions", ".stage-abc-1"));
    mkdirSync(path.join(root, "versions", ".keepme"));
    link("wolfpack", "1.4.0");
    link("previous", "1.1.0");
    prune(root);
    expect(readdirSync(path.join(root, "versions")).sort()).toEqual([".keepme", "1.1.0", "1.3.0", "1.4.0"]);
  });
});
