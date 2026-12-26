import { describe, expect, it } from "vitest";
import { buildManifest, diffManifests, planPrune } from "./kb-revisions-pure.js";

const DAY = 86_400_000;
const NOW = 100 * DAY;
const rows = (...ts: number[]) => ts.map((t, i) => ({ rev: i + 1, ts: t }));

describe("planPrune", () => {
  const lim = { days: 30, maxChanges: 3 };
  it.each([
    ["empty log", [], 0, undefined],
    ["all old but within the count limit", rows(0, 0, 0), 0, undefined],
    ["old rows beyond the count limit are dropped", rows(0, 0, 0, 0, 0), 2, 2],
    ["recent rows beyond the count limit are kept", rows(NOW, NOW, NOW, NOW, NOW), 0, undefined],
    ["stops at the first row inside the window", rows(0, NOW, 0, 0, 0), 1, 1],
    ["row exactly at the cutoff is kept", rows(70 * DAY, 70 * DAY, 70 * DAY, 70 * DAY), 0, undefined],
    ["row one ms older than the cutoff is dropped", rows(70 * DAY - 1, 70 * DAY, 70 * DAY, 70 * DAY), 1, 1],
  ])("%s", (_n, r, drop, floor) => {
    expect(planPrune(r, lim, NOW)).toEqual({ drop, floor });
  });
});

describe("buildManifest", () => {
  it("sorts files by path and carries the header fields", () => {
    const m = buildManifest(
      "d",
      "e1",
      7,
      2,
      new Map([
        ["b.md", "h2"],
        ["a.md", "h1"],
      ]),
    );
    expect(m).toEqual({ domain: "d", epoch: "e1", revision: 7, floor: 2, files: { "a.md": "h1", "b.md": "h2" } });
    expect(Object.keys(m.files)).toEqual(["a.md", "b.md"]);
  });
  it("empty input gives empty files", () => {
    expect(buildManifest("d", "e", 0, 0, new Map()).files).toEqual({});
  });
});

describe("diffManifests", () => {
  it("reports adds and changes as want and removals as deletes, sorted", () => {
    const hub = new Map([
      ["entries/b.md", "h2"],
      ["entries/a.md", "h1"],
      ["entries/same.md", "s"],
    ]);
    const theirs = { "entries/a.md": "old", "entries/same.md": "s", "retired/z.md": "x", "entries/y.md": "x" };
    expect(diffManifests(hub, theirs)).toEqual({ want: ["entries/a.md", "entries/b.md"], deletes: [{ path: "entries/y.md" }, { path: "retired/z.md" }] });
  });
  it("ignores their paths outside the synced set", () => {
    expect(diffManifests(new Map(), { "notes/x.md": "h", ".hidden": "h" })).toEqual({ want: [], deletes: [] });
  });
  it("empty on both sides", () => {
    expect(diffManifests(new Map(), {})).toEqual({ want: [], deletes: [] });
  });
});
