import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createWork } from "@wolfpack/kb/client";
import { workLedgerFile } from "@wolfpack/kb/shared";
import { hubRoots, packFile } from "../layout.js";
import { runCutover, snapshotHub } from "./index.js";
import { checklist } from "./steps/checklist.js";
import { verifyCutover } from "./verify.js";
import type { CutoverContext } from "./types.js";

function fx() {
  const root = mkdtempSync(join(tmpdir(), "cutover-v-"));
  const hubData = join(root, "hub");
  const backupDir = join(root, "backup");
  const d = join(hubData, "kb", "base", "domains", "alpha");
  mkdirSync(join(d, "work"), { recursive: true });
  mkdirSync(join(d, "entries"), { recursive: true });
  createWork(hubRoots(hubData), { kind: "task", title: "T", domain: "alpha", assignee: "alpha", stage: "shipped", successCriteria: "it ships" } as never);
  writeFileSync(join(d, "entries", "e1.md"), "x");
  writeFileSync(join(hubData, "work-epoch"), "aaaaaaaa");
  return { root, hubData, backupDir, d };
}
const packYaml = (hubData: string) => {
  mkdirSync(dirname(packFile(hubData)), { recursive: true });
  writeFileSync(packFile(hubData), "version: 1\nrevision: 1\npack: { id: demo, name: demo, owner: owner }\nmachines: { acme: { roles: [worker], channel: stable } }\nwolves:\n  alpha: { machine: acme }\n");
};

describe("cutover outbox preflight", () => {
  it("apply refuses while a visible machine outbox has a pending entry", async () => {
    const f = fx();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    const wd = join(f.root, "workerd");
    mkdirSync(join(wd, "outbox"), { recursive: true });
    writeFileSync(join(wd, "outbox", "000000000000001-000001-a.json"), "{}");
    await expect(runCutover({ mode: "apply", hubData: f.hubData, backupDir: f.backupDir, steps: [], log: () => {}, ledgerFreshMs: 0, noPortCheck: true, workerdData: [wd] })).rejects.toThrow(/outbox not drained/);
    rmSync(join(wd, "outbox", "000000000000001-000001-a.json"));
    await runCutover({ mode: "apply", hubData: f.hubData, backupDir: f.backupDir, steps: [], log: () => {}, ledgerFreshMs: 0, noPortCheck: true, workerdData: [wd] });
    expect(readFileSync(join(f.backupDir, "checklist.d", "00-outbox.md"), "utf8")).toMatch(/drain each machine/);
  });
});

describe("cutover checklist step", () => {
  it("assembles the parts in order with headings, and a second run is a no-op", async () => {
    const f = fx();
    mkdirSync(join(f.backupDir, "checklist.d"), { recursive: true });
    writeFileSync(join(f.backupDir, "checklist.d", "b.md"), "- second\n");
    writeFileSync(join(f.backupDir, "checklist.d", "a.md"), "- first\n");
    const ctx: CutoverContext = { hubData: f.hubData, backupDir: f.backupDir, log: () => {} };
    expect((await checklist.check(ctx)).state).toBe("pending");
    await checklist.run(ctx);
    expect(readFileSync(join(f.backupDir, "cutover-checklist.md"), "utf8")).toBe("# Cutover checklist\n\n## a\n\n- first\n\n## b\n\n- second\n");
    expect((await checklist.check(ctx)).state).toBe("done");
    writeFileSync(join(f.backupDir, "checklist.d", "c.md"), "- third\n");
    expect((await checklist.check(ctx)).state).toBe("pending");
  });
});

describe("cutover verify", () => {
  it("passes a consistent hub, fails a count drop and a tampered snapshot", async () => {
    const f = fx();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    packYaml(f.hubData);
    expect(await verifyCutover(f)).toEqual([]);
    // legacy files stay in place, so only the ledger can show a failed import
    const ledger = workLedgerFile(hubRoots(f.hubData));
    const saved = readFileSync(ledger);
    rmSync(ledger);
    expect((await verifyCutover(f)).join()).toMatch(/work items: 0 in the ledger after apply, 1 legacy files before/);
    writeFileSync(ledger, saved);
    expect(await verifyCutover(f)).toEqual([]);
    appendFileSync(join(f.backupDir, "snapshot.tar"), "x");
    expect((await verifyCutover(f)).join()).toMatch(/snapshot:/);
  });

  it("requires a new epoch once work-import ran", async () => {
    const f = fx();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    packYaml(f.hubData);
    writeFileSync(join(f.backupDir, "cutover-state.json"), JSON.stringify({ steps: { "work-import": { doneAt: "x" } } }));
    expect((await verifyCutover(f)).join()).toMatch(/epoch did not change/);
    writeFileSync(join(f.hubData, "work-epoch"), "bbbbbbbb");
    expect(await verifyCutover(f)).toEqual([]);
  });

  it("reports the missing build when boot-check cannot run", async () => {
    const f = fx();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    packYaml(f.hubData);
    const built = existsSync(new URL("../cli.js", import.meta.url).pathname);
    const problems = await verifyCutover({ ...f, bootCheck: true });
    if (built) expect(problems).toEqual([]); // a built hubd is started for real
    else expect(problems.join()).toMatch(/hubd build/);
  });
});
