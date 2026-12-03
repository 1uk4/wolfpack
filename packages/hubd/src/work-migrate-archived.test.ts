import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { acquireWorkWriterLock } from "@wolfpack/engine";
import { loadWorkState } from "@wolfpack/kb/client";
import { workLedgerFile } from "@wolfpack/kb/shared";
import { hubRoots } from "./layout.js";
import { workMigrateArchived } from "./work-migrate-archived.js";

const F = "work-acme-AAAAAAA";
const legacyLedger = [
  { type: "work.created", id: F, at: "2026-11-01 09:00", kind: "feature", domain: "acme", title: "alpha", assignee: "ranger", stage: "in_build" },
  { type: "work.staged", id: F, at: "2026-11-02 09:00", to: "shipped" },
  { type: "work.staged", id: F, at: "2026-11-03 09:00", to: "archived" },
].map((e) => JSON.stringify(e)).join("\n") + "\n";

function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-migarch-"));
  const roots = hubRoots(dataDir);
  mkdirSync(dirname(workLedgerFile(roots)), { recursive: true });
  writeFileSync(workLedgerFile(roots), legacyLedger);
  return { dataDir, roots };
}

describe("hubd work-migrate-archived", () => {
  it("backs up the ledger, moves archived items to the flag at their last stage, and a second run changes nothing", () => {
    const { dataDir, roots } = rig();
    const dry = workMigrateArchived({ dataDir, dryRun: true });
    expect(dry).toEqual({ migrated: [F] });
    expect(readFileSync(workLedgerFile(roots), "utf-8")).toBe(legacyLedger);

    const run = workMigrateArchived({ dataDir });
    expect(run.migrated).toEqual([F]);
    expect(loadWorkState(roots).get(F as never)).toMatchObject({ stage: "shipped", archived: true });
    expect(readFileSync(join(run.backup!, "work-events.jsonl"), "utf-8")).toBe(legacyLedger);

    const after = readFileSync(workLedgerFile(roots), "utf-8");
    expect(workMigrateArchived({ dataDir })).toEqual({ migrated: [] });
    expect(readFileSync(workLedgerFile(roots), "utf-8")).toBe(after);
    expect(readdirSync(join(dataDir, "backups"))).toHaveLength(1);
  });

  it("refuses while another writer holds the data dir, writing nothing", () => {
    const { dataDir, roots } = rig();
    const lock = acquireWorkWriterLock(dataDir);
    try {
      expect(() => workMigrateArchived({ dataDir })).toThrow(/stop hubd first/);
    } finally {
      lock.release();
    }
    expect(readFileSync(workLedgerFile(roots), "utf-8")).toBe(legacyLedger);
    expect(existsSync(join(dataDir, "backups"))).toBe(false);
  });
});
