import { describe, expect, it } from "vitest";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWork, loadWorkState, resolveWorkItem } from "@wolfpack/kb-store/client";
import { workLedgerFile } from "@wolfpack/kb-store/shared";
import { hubRoots } from "../../ports/layout.js";
import { workCompact } from "./work-compact.js";

/** A hub data dir with one task whose ledger also carries the old note / bound / unbound lines. */
function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-compact-"));
  const roots = hubRoots(dataDir);
  const { id } = createWork(roots, { kind: "task", domain: "acme", title: "alpha", assignee: "ranger" });
  const legacy = [
    { type: "work.bound", id, at: "2026-11-02 09:00", wolf: "ranger" },
    { type: "work.noted", id, at: "2026-11-02 09:05", text: "found the bug" },
    { type: "work.noted", id, at: "2026-11-02 10:30", text: "fixed it" },
    { type: "work.unbound", id, at: "2026-11-02 11:00", wolf: "ranger" },
  ];
  appendFileSync(workLedgerFile(roots), legacy.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { dataDir, roots, id };
}
const lines = (roots: ReturnType<typeof hubRoots>) =>
  readFileSync(workLedgerFile(roots), "utf-8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { type: string });

describe("hubd work-compact", () => {
  it("rewrites old notes as Record lines, drops note/bound/unbound lines, and a second run changes nothing", () => {
    const { dataDir, roots, id } = rig();
    const before = loadWorkState(roots).get(id as never);

    const dry = workCompact({ dataDir, dryRun: true });
    expect(dry).toMatchObject({ notes: 2, dropped: 4 });
    expect(lines(roots)).toHaveLength(5); // dry run writes nothing

    const run = workCompact({ dataDir });
    expect(run).toMatchObject({ notes: 2, dropped: 4 });
    expect(lines(roots).map((l) => l.type)).toEqual(["work.created"]);
    const body = resolveWorkItem(roots, "acme", id)!.body;
    expect(body).toContain("09:05 [hub\u00b7note] found the bug");
    expect(body).toContain("10:30 [hub\u00b7note] fixed it");
    expect(loadWorkState(roots).get(id as never)).toEqual(before); // the fold never saw them

    const after = readFileSync(workLedgerFile(roots), "utf-8");
    expect(workCompact({ dataDir })).toMatchObject({ notes: 0, dropped: 0 });
    expect(readFileSync(workLedgerFile(roots), "utf-8")).toBe(after);
    expect(resolveWorkItem(roots, "acme", id)!.body).toBe(body);
  });

  it("skips a line whose id is already in the Record (a rerun after a crash between the .md and the ledger)", () => {
    const { dataDir, roots, id } = rig();
    const original = readFileSync(workLedgerFile(roots), "utf-8");
    workCompact({ dataDir });
    const body = resolveWorkItem(roots, "acme", id)!.body;
    // the ledger rewrite "did not happen": the ledger is as it was (same lines, same line numbers, so the same note ids)
    writeFileSync(workLedgerFile(roots), original);
    expect(workCompact({ dataDir })).toMatchObject({ notes: 2, appended: 0, dropped: 4 });
    expect(resolveWorkItem(roots, "acme", id)!.body).toBe(body);
  });
});
