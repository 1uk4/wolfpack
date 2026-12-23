import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Observation } from "../ledger/types.js";
import { observationIds } from "../pool/observation-id.js";
import { denLayout, isValidWorkspaceName, layoutMarkerPath, listPlaces, parsePlace, placeDir, placeKey, writeLayoutMarker, type Place } from "./layout.js";

let den: string;
beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "layout-"));
});
afterEach(() => {
  rmSync(den, { recursive: true, force: true });
});

describe("den layout marker", () => {
  it("reads as legacy when the marker is missing or garbage, focus once written", async () => {
    expect(denLayout(den)).toBe("legacy");
    mkdirSync(join(den, "memory"), { recursive: true });
    writeFileSync(layoutMarkerPath(den), "{not json");
    expect(denLayout(den)).toBe("legacy");
    writeFileSync(layoutMarkerPath(den), JSON.stringify({ layout: "other" }));
    expect(denLayout(den)).toBe("legacy");
    await writeLayoutMarker(den, new Date("2026-12-03T10:00:00.000Z"));
    expect(denLayout(den)).toBe("focus");
  });
});

describe("placeDir", () => {
  it("maps each place to its directory", () => {
    expect(placeDir(den, { kind: "legacy" })).toBe(join(den, "memory", "topics"));
    expect(placeDir(den, { kind: "workspace", workspace: "alpha" })).toBe(join(den, "alpha", "topics"));
    expect(placeDir(den, { kind: "pack" })).toBe(join(den, "pack", "topics"));
    expect(placeDir(den, { kind: "inbox" })).toBe(join(den, "inbox"));
  });
  it("refuses an invalid workspace", () => {
    expect(() => placeDir(den, { kind: "workspace", workspace: "../x" })).toThrow();
  });
});

describe("workspace names", () => {
  it("rejects reserved, empty and unsafe names and accepts plain ones", () => {
    for (const bad of ["", "../x", "a/b", ".", "..", "pack", "inbox", "memory", "wolfd", ".memory", "Pack", "archive"]) {
      expect(isValidWorkspaceName(bad), bad).toBe(false);
    }
    for (const ok of ["alpha", "acme-demo", "ranger_2"]) expect(isValidWorkspaceName(ok), ok).toBe(true);
  });
});

describe("listPlaces", () => {
  it("lists only legacy before migration, and the real places after", async () => {
    mkdirSync(join(den, "alpha", "topics"), { recursive: true });
    expect(listPlaces(den)).toEqual([{ kind: "legacy" }]);
    await writeLayoutMarker(den, new Date());
    mkdirSync(join(den, "pack", "topics"), { recursive: true });
    mkdirSync(join(den, "inbox"), { recursive: true });
    mkdirSync(join(den, "howler", "topics"), { recursive: true });
    mkdirSync(join(den, "acme"), { recursive: true }); // no topics/: not a place
    mkdirSync(join(den, "wolfd", "topics"), { recursive: true }); // reserved: not a place
    expect(listPlaces(den)).toEqual([
      { kind: "pack" },
      { kind: "inbox" },
      { kind: "workspace", workspace: "alpha" },
      { kind: "workspace", workspace: "howler" },
    ]);
  });
});

describe("place keys", () => {
  it("round-trips and rejects unknown keys", () => {
    const places: Place[] = [{ kind: "workspace", workspace: "alpha" }, { kind: "pack" }, { kind: "inbox" }];
    for (const p of places) expect(parsePlace(placeKey(p))).toEqual(p);
    expect(placeKey({ kind: "workspace", workspace: "alpha" })).toBe("workspace:alpha");
    expect(parsePlace("workspace:../x")).toBeUndefined();
    expect(parsePlace("bogus")).toBeUndefined();
  });
});

describe("Observation.focus in pool lines", () => {
  it("parses an old line without focus, round-trips a focused one, and keeps the id", () => {
    const old = '{"timestamp":"2026-11-01T00:00:00.000Z","content":"x","tokenCount":3}';
    const focused: Observation = { timestamp: "2026-11-01T00:00:00.000Z", content: "x", tokenCount: 3, focus: { workspace: "alpha", itemId: "i1" } };
    const a = JSON.parse(old) as Observation;
    const b = JSON.parse(JSON.stringify(focused)) as Observation;
    expect(a.focus).toBeUndefined();
    expect(b.focus).toEqual({ workspace: "alpha", itemId: "i1" });
    expect(observationIds([a])).toEqual(observationIds([b]));
  });
});
