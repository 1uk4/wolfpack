import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { consolidateStatePath, readConsolidateState } from "./existing-section.js";

const dens: string[] = [];
afterEach(() => {
  for (const d of dens.splice(0)) rmSync(d, { recursive: true, force: true });
});

function denWith(scope: Record<string, unknown>): string {
  const den = mkdtempSync(join(tmpdir(), "marker-"));
  dens.push(den);
  mkdirSync(join(den, "memory"), { recursive: true });
  writeFileSync(consolidateStatePath(den), JSON.stringify({ scopes: { den: { at: "2026-10-01T00:00:00Z", hashes: { a: "h" }, ...scope } } }));
  return den;
}

describe("readConsolidateState", () => {
  it("keeps a well-formed blind-drop count and aimed list", () => {
    const st = readConsolidateState(denWith({ blindDrops: 1, aimed: ["a", "b"] }), "den");
    expect([st?.blindDrops, st?.aimed]).toEqual([1, ["a", "b"]]);
  });

  it("treats a malformed blind-drop count or aimed list as absent, keeping the marker itself", () => {
    const st = readConsolidateState(denWith({ blindDrops: "2", aimed: ["a", 3] }), "den");
    expect(st?.hashes).toEqual({ a: "h" });
    expect([st?.blindDrops, st?.aimed]).toEqual([undefined, undefined]);
  });
});
