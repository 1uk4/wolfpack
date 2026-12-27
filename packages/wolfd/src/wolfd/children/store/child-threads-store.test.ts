/** The child-threads.json backend: a thread-shaped row per child that round-trips the record exactly. */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { childThreadStore, childThreadsFile } from "./child-threads-store.js";
import type { ChildRecord } from "./subagent-store.js";

const dens: string[] = [];
const newDen = () => {
  const d = mkdtempSync(join(tmpdir(), "child-threads-"));
  dens.push(d);
  return d;
};
afterEach(() => {
  for (const d of dens.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A record with every field a child has today. */
const full: ChildRecord = {
  id: "w/sub-1",
  conversationId: "41",
  ownerTaskId: "task-9",
  parentThreadId: "w/feature-work-x-1",
  agent: "tester",
  name: "alpha",
  brief: "do it",
  originalBrief: "do the thing",
  tier: "smart",
  cwd: "/tmp/wt",
  isolation: "worktree",
  workspace: { path: "/tmp/wt", branch: "b", repo: { mainDir: "/tmp/main", toplevel: "/tmp/main" } } as never,
  guardDir: "/tmp/wt",
  state: "waiting",
  startedAt: "2026-12-01T10:00:00.000Z",
  runStartedAt: "2026-12-01T10:05:00.000Z",
  finishedAt: "2026-12-01T10:09:00.000Z",
  step: "reading",
  tokens: 1234,
  taskId: "work-x-1",
  resuming: { at: 7 },
  queuedSeq: 3,
  pending: ["m1", "m2"],
  base: "abc123",
  mainWatch: { path: "/tmp/main", head: "h", count: 2, hash: "x" },
  mainWarning: "main moved",
  mergeTried: true,
  resolves: "w/sub-0",
  stopping: "owner",
  outbox: [{ n: 1, id: "1.1", text: "hello" }],
};
const minimal: ChildRecord = {
  id: "w/sub-2",
  conversationId: "42",
  ownerTaskId: "",
  parentThreadId: "w/home",
  agent: "tester",
  name: "beta",
  brief: "",
  tier: "smart",
  cwd: "",
  isolation: "none",
  state: "queued",
  startedAt: "2026-12-01T11:00:00.000Z",
  runStartedAt: "2026-12-01T11:00:00.000Z",
  tokens: 0,
  outbox: [],
};

describe("childThreadStore", () => {
  it("round-trips every field of a record, and keeps the order", () => {
    const den = newDen();
    const store = childThreadStore(den);
    store.save([full, minimal]);
    expect(childThreadStore(den).load()).toEqual([full, minimal]);
  });

  it("writes thread-shaped rows: summary fields apart from the child's policy fields", () => {
    const den = newDen();
    childThreadStore(den).save([full]);
    const file = JSON.parse(readFileSync(childThreadsFile(den), "utf8")) as { threads: Array<Record<string, unknown>> };
    expect(file.threads).toHaveLength(1);
    const row = file.threads[0];
    expect(row.id).toBe("w/sub-1");
    expect(row.conversationId).toBe("41");
    expect(row.summary).toEqual({
      state: "waiting",
      startedAt: "2026-12-01T10:00:00.000Z",
      runStartedAt: "2026-12-01T10:05:00.000Z",
      finishedAt: "2026-12-01T10:09:00.000Z",
      tokens: 1234,
      taskId: "work-x-1",
      name: "alpha",
      agent: "tester",
      parentThreadId: "w/feature-work-x-1",
    });
    expect(Object.keys(row.child as object)).toContain("outbox");
    expect((row.child as Record<string, unknown>).queuedSeq).toBe(3);
    expect((row.child as Record<string, unknown>).state).toBeUndefined();
  });

  it("skips a bad row and reports it; an unreadable file is moved aside", () => {
    const den = newDen();
    const store = childThreadStore(den);
    store.save([minimal]);
    const good = JSON.parse(readFileSync(childThreadsFile(den), "utf8")).threads[0];
    writeFileSync(
      childThreadsFile(den),
      JSON.stringify({ threads: [good, { id: "x" }, null, { ...good, id: "y", summary: { ...good.summary, state: "levitating" } }] }),
    );
    const errors: unknown[] = [];
    expect(store.load((e) => errors.push(e))).toEqual([minimal]);
    expect(errors).toHaveLength(3);
    writeFileSync(childThreadsFile(den), "{ not json");
    const quarantined: unknown[] = [];
    expect(store.load((e) => quarantined.push(e))).toEqual([]);
    expect(String((quarantined[0] as Error).message)).toContain("child-threads.json.corrupt-");
    expect(existsSync(childThreadsFile(den))).toBe(false);
    expect(readdirSync(join(den, "wolfd")).filter((f) => f.includes("child-threads.json.corrupt"))).toHaveLength(1);
  });
});
