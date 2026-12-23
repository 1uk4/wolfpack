import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { changeTree, filterFiles, statusCounts, totals, type FileChange } from "./changes-model.ts";

const f = (path: string, status: "A" | "M" | "D", added: number, removed: number, binary = false): FileChange => ({
  path,
  status,
  added,
  removed,
  binary,
  source: "journal",
});
const FILES = [
  f("src/a.ts", "M", 3, 1),
  f("src/ui/b.tsx", "A", 10, 0),
  f("src/ui/c.tsx", "D", 0, 7),
  f("img/x.png", "M", 0, 0, true),
  f("README.md", "M", 1, 1),
];

describe("changes model", () => {
  it("sums files, added and removed", () => {
    assert.deepEqual(totals(FILES), { files: 5, added: 14, removed: 9 });
  });
  it("counts by status", () => {
    assert.deepEqual(statusCounts(FILES), { A: 1, M: 3, D: 1 });
  });
  it("groups into a folder tree, folders first, with rolled-up counts", () => {
    const t = changeTree(FILES);
    assert.deepEqual(
      t.map((n) => n.name),
      ["img", "src", "README.md"],
    );
    const src = t[1]!;
    assert.equal(src.kind, "dir");
    assert.deepEqual([src.added, src.removed, src.fileCount], [13, 8, 3]);
    assert.deepEqual(
      src.children!.map((n) => n.name),
      ["ui", "a.ts"],
    );
    assert.equal(src.children![0]!.children![1]!.file!.status, "D");
  });
  it("filters by status chip and by text, both applied", () => {
    assert.deepEqual(
      filterFiles(FILES, { statuses: ["A", "D"], text: "" }).map((x) => x.path),
      ["src/ui/b.tsx", "src/ui/c.tsx"],
    );
    assert.deepEqual(
      filterFiles(FILES, { statuses: [], text: "UI/" }).map((x) => x.path),
      ["src/ui/b.tsx", "src/ui/c.tsx"],
    );
    assert.deepEqual(
      filterFiles(FILES, { statuses: ["M"], text: "ui" }).map((x) => x.path),
      [],
    );
  });
  it("joins single-child folder chains into one row", () => {
    const t = changeTree([f("apps/console/src/a.ts", "M", 1, 0), f("apps/console/src/b.ts", "M", 2, 0), f("apps/console/x/y.ts", "A", 1, 0)]);
    assert.deepEqual(
      t.map((n) => n.name),
      ["apps/console"],
    );
    assert.deepEqual(
      t[0]!.children!.map((n) => n.name),
      ["src", "x"],
    );
    assert.equal(t[0]!.path, "apps/console");
    assert.equal(t[0]!.fileCount, 3);
  });
});
