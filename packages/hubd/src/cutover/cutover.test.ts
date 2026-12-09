import { createHash } from "node:crypto";
import { appendFileSync, existsSync, symlinkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCutover, snapshotHub, verifySnapshot } from "./index.js";
import type { CutoverStep } from "./types.js";

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, base) : [p.slice(base.length + 1)];
  });
}
const treeHash = (dir: string) => {
  const h = createHash("sha256");
  for (const f of walk(dir)) h.update(f).update(readFileSync(join(dir, f)));
  return h.digest("hex");
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cutover-"));
  const hubData = join(root, "hub");
  const backupDir = join(root, "backup");
  mkdirSync(join(hubData, "ledger"), { recursive: true });
  writeFileSync(join(hubData, "ledger", "work-events.jsonl"), '{"n":1}\n');
  writeFileSync(join(hubData, "registry.json"), "{}");
  return { root, hubData, backupDir };
}
const marker: CutoverStep = {
  name: "marker",
  check: (c) => ({ state: existsSync(join(c.hubData, "pack.yaml")) ? "done" : "pending" }),
  plan: () => ["write pack.yaml"],
  run: (c) => writeFileSync(join(c.hubData, "pack.yaml"), "id: alpha\n"),
};
const base = (f: ReturnType<typeof fixture>, extra: object = {}) => ({ hubData: f.hubData, backupDir: f.backupDir, steps: [marker], log: () => {}, ledgerFreshMs: 0, noPortCheck: true, ...extra });

describe("cutover", () => {
  it("an immediate rerun after apply is accepted: the ledger cutover wrote is not a live hub", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    const ledgerStep: CutoverStep = {
      name: "ledger-write",
      check: (c) => ({ state: existsSync(join(c.hubData, "ledger", "done")) ? "done" : "pending" }),
      plan: () => ["append"],
      run: (c) => {
        appendFileSync(join(c.hubData, "ledger", "work-events.jsonl"), '{"n":2}\n');
        writeFileSync(join(c.hubData, "ledger", "done"), "1");
      },
    };
    const o = { ...base(f, { steps: [ledgerStep], ledgerFreshMs: 120_000 }), mode: "apply" as const };
    const first: string[] = [];
    await runCutover({ ...o, ledgerFreshMs: 0, log: (l) => first.push(l) });
    const second: string[] = [];
    await runCutover({ ...o, log: (l) => second.push(l) });
    expect(second.some((l) => l.startsWith("ledger-write: skipped"))).toBe(true);
    // a hub writing afterwards is still seen as live
    await new Promise((r) => setTimeout(r, 20));
    appendFileSync(join(f.hubData, "ledger", "work-events.jsonl"), '{"n":3}\n');
    await expect(runCutover(o)).rejects.toThrow(/live/);
  });

  it("apply refuses without a verified backup", async () => {
    const f = fixture();
    await expect(runCutover({ ...base(f), mode: "apply" })).rejects.toThrow(/backup/i);
    expect(existsSync(join(f.hubData, "pack.yaml"))).toBe(false);
  });

  it("a tampered tar fails verify", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    expect((await verifySnapshot(f.backupDir)).ok).toBe(true);
    appendFileSync(join(f.backupDir, "snapshot.tar"), "x");
    expect((await verifySnapshot(f.backupDir)).ok).toBe(false);
  });

  it("apply refuses while a listener answers on the hub port", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    const srv = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    const port = (srv.address() as { port: number }).port;
    try {
      await expect(runCutover({ ...base(f), mode: "apply", hubHost: "127.0.0.1", hubPort: port })).rejects.toThrow(/live.*listener|listening/i);
    } finally {
      srv.close();
    }
  });

  it("apply refuses while the pid file names a live process", async () => {
    const f = fixture();
    mkdirSync(join(f.hubData, "run"));
    writeFileSync(join(f.hubData, "run", "hubd.pid"), String(process.pid));
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    await expect(runCutover({ ...base(f), mode: "apply" })).rejects.toThrow(/pid/i);
  });

  it("apply refuses while the ledger was written recently", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    await expect(runCutover({ ...base(f, { ledgerFreshMs: 60_000 }), mode: "apply" })).rejects.toThrow(/ledger/i);
  });

  it("plan writes nothing", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    const before = [treeHash(f.hubData), treeHash(f.backupDir)];
    const lines: string[] = [];
    await runCutover({ ...base(f, { log: (l: string) => lines.push(l) }), mode: "plan" });
    expect([treeHash(f.hubData), treeHash(f.backupDir)]).toEqual(before);
    expect(lines.join("\n")).toContain("write pack.yaml");
  });

  it("a second apply is a no-op and the originals are kept", async () => {
    const f = fixture();
    const originals = new Map(walk(f.hubData).map((p) => [p, readFileSync(join(f.hubData, p), "utf8")]));
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    const first: string[] = [];
    await runCutover({ ...base(f, { log: (l: string) => first.push(l) }), mode: "apply" });
    expect(first.join("\n")).toMatch(/marker: done/);
    const after = [treeHash(f.hubData), treeHash(f.backupDir)];
    const second: string[] = [];
    await runCutover({ ...base(f, { log: (l: string) => second.push(l) }), mode: "apply" });
    expect(second.join("\n")).toMatch(/marker: skipped/);
    expect([treeHash(f.hubData), treeHash(f.backupDir)]).toEqual(after);
    for (const [p, body] of originals) expect(readFileSync(join(f.hubData, p), "utf8")).toBe(body);
  });

  it("apply refuses when the ledger changed after the snapshot, and accepts an untouched hub", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    await runCutover({ ...base(f), mode: "plan" });
    appendFileSync(join(f.hubData, "ledger", "work-events.jsonl"), '{"n":2}\n');
    await expect(runCutover({ ...base(f), mode: "apply" })).rejects.toThrow(/changed since the snapshot; take a new snapshot/);
    expect(existsSync(join(f.hubData, "pack.yaml"))).toBe(false);
    const g = fixture();
    await snapshotHub({ hubData: g.hubData, backupDir: g.backupDir });
    await runCutover({ ...base(g), mode: "apply" });
    expect(existsSync(join(g.hubData, "pack.yaml"))).toBe(true);
  });

  it("a rerun after a partial apply skips the stale check because steps already ran", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    const ledgerStep: CutoverStep = {
      name: "ledger-write",
      check: (c) => ({ state: existsSync(join(c.hubData, "ledger", "done")) ? "done" : "pending" }),
      plan: () => ["append"],
      run: (c) => {
        appendFileSync(join(c.hubData, "ledger", "work-events.jsonl"), '{"n":2}\n');
        writeFileSync(join(c.hubData, "ledger", "done"), "1");
      },
    };
    const boom: CutoverStep = { name: "boom", check: () => ({ state: "pending" }), plan: () => [], run: () => { throw new Error("boom"); } };
    await expect(runCutover({ ...base(f, { steps: [ledgerStep, boom] }), mode: "apply" })).rejects.toThrow(/boom/);
    await runCutover({ ...base(f, { steps: [ledgerStep, marker] }), mode: "apply" });
    expect(existsSync(join(f.hubData, "pack.yaml"))).toBe(true);
  });

  it("plan and apply need --hub-port or noPortCheck", async () => {
    const f = fixture();
    await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    await expect(runCutover({ ...base(f, { noPortCheck: false }), mode: "plan" })).rejects.toThrow(/--hub-port.*--no-port-check/);
  });

  it("snapshot refuses a live hub, a backup dir inside the data dir before creating it, and notes symlinks", async () => {
    const f = fixture();
    await expect(snapshotHub({ hubData: f.hubData, backupDir: f.backupDir, live: { ledgerFreshMs: 60_000 } })).rejects.toThrow(/looks live/);
    expect(existsSync(f.backupDir)).toBe(false);
    const inside = join(f.hubData, "bk", "deeper");
    await expect(snapshotHub({ hubData: f.hubData, backupDir: inside })).rejects.toThrow(/inside the hub data dir/);
    expect(existsSync(join(f.hubData, "bk"))).toBe(false);
    symlinkSync(f.root, join(f.hubData, "link"));
    const m = await snapshotHub({ hubData: f.hubData, backupDir: f.backupDir });
    expect(m.symlinks).toEqual(["link"]);
    expect(m.files.map((x) => x.path)).not.toContain("link");
  });
});
