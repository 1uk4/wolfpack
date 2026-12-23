import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWork, resolveWorkItem } from "@wolfpack/kb-store/client";
import { workLedgerFile } from "@wolfpack/kb-store/shared";
import { hubRoots } from "../../ports/layout.js";
import { workCompact } from "./work-compact.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

describe("work-compact on disk", () => {
  it("writes the ledger as the kept lines + \\n, backs up the original bytes and the .md, drops the epoch file", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-compact-golden-"));
    tmp.push(dataDir);
    const roots = hubRoots(dataDir);
    const { id } = createWork(roots, { kind: "task", domain: "acme", title: "alpha", assignee: "ranger" });
    appendFileSync(
      workLedgerFile(roots),
      [
        JSON.stringify({ type: "work.bound", id, at: "2026-11-02 09:00", wolf: "ranger" }),
        JSON.stringify({ type: "work.noted", id, at: "2026-11-02 09:05", text: "found the bug" }),
      ].join("\n") + "\n",
    );
    const original = readFileSync(workLedgerFile(roots), "utf8");
    const mdBefore = readFileSync(resolveWorkItem(roots, "acme", id)!.filePath!, "utf8");
    writeFileSync(join(roots.denLocal, "work-epoch"), "x");

    const r = workCompact({ dataDir, now: () => new Date("2026-11-03T04:05:06.789Z") });

    expect(readFileSync(workLedgerFile(roots), "utf8")).toBe(original.split("\n")[0] + "\n");
    const probe = join(dataDir, "probe");
    writeFileSync(probe, "");
    expect(statSync(workLedgerFile(roots)).mode & 0o777).toBe(statSync(probe).mode & 0o777);
    expect(r.backup).toBe(join(dataDir, "backups", "work-compact-2026-11-03T04-05-06-789Z"));
    expect(readFileSync(join(r.backup!, "work-events.jsonl"), "utf8")).toBe(original);
    expect(readFileSync(join(r.backup!, `${id}.md`), "utf8")).toBe(mdBefore);
    expect(existsSync(join(roots.denLocal, "work-epoch"))).toBe(false);
    expect(readdirSync(join(dataDir, "ledger")).filter((n) => n.includes(".tmp-"))).toEqual([]);
  });

  it("a hub with no ledger compacts to nothing", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-compact-golden-"));
    tmp.push(dataDir);
    mkdirSync(dataDir, { recursive: true });
    expect(workCompact({ dataDir })).toEqual({ notes: 0, appended: 0, dropped: 0, kept: [] });
  });
});
