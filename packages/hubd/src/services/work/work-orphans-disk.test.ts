import { chmodSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWork, resolveWorkItem } from "@wolfpack/kb-store/client";
import { workDir } from "@wolfpack/kb-store/shared";
import { hubRoots } from "../../ports/layout.js";
import { cleanOrphans } from "./work-orphans.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-orphans-"));
  tmp.push(dataDir);
  const roots = hubRoots(dataDir);
  const ids = ["a", "b", "c", "d", "e"].map((t) => createWork(roots, { kind: "task", domain: "acme", title: t, assignee: "ranger" }).id);
  return { dataDir, roots, ids };
}

describe("work-orphans disk checks", () => {
  it("finds an item whose .md is gone and deletes it on --apply; items with a .md stay", () => {
    const { dataDir, roots, ids } = rig();
    unlinkSync(resolveWorkItem(roots, "acme", ids[0]!)!.filePath!);
    expect(cleanOrphans(dataDir, { apply: false }).orphans.map((o) => o.id)).toEqual([ids[0]]);
    const r = cleanOrphans(dataDir, { apply: true });
    expect(r.deleted).toEqual([ids[0]]);
    expect(cleanOrphans(dataDir, { apply: false }).orphans).toEqual([]);
  });

  it("skips (does not claim an orphan) when the domain work dir is unreadable", () => {
    const { dataDir, roots, ids } = rig();
    unlinkSync(resolveWorkItem(roots, "acme", ids[0]!)!.filePath!);
    const dir = workDir(roots, "acme");
    chmodSync(dir, 0o000);
    try {
      const r = cleanOrphans(dataDir, { apply: false });
      expect(r.orphans).toEqual([]);
      expect(r.skipped.some((s) => s.id === ids[0] && /missing or unreadable/.test(s.reason))).toBe(true);
    } finally {
      chmodSync(dir, 0o755);
    }
  });
});
