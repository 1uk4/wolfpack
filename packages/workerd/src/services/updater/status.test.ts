// wolfpack-test: no-cache
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, idleStatus, lockFile, toUpdateState } from "./status.js";

let root = "";
beforeEach(() => void (root = mkdtempSync(path.join(tmpdir(), "status-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("update lock", () => {
  it("is exclusive, and a release only removes the lock it holds", () => {
    const a = acquireLock(root)!;
    expect(acquireLock(root)).toBeUndefined();
    a();
    expect(existsSync(lockFile(root))).toBe(false);
  });
  it("takes over a lock whose process is gone", () => {
    mkdirSync(path.join(root, "update"), { recursive: true });
    writeFileSync(lockFile(root), JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
    expect(acquireLock(root)).toBeTypeOf("function");
  });
  it("a release after a takeover leaves the new holder's lock alone", () => {
    const a = acquireLock(root)!;
    writeFileSync(lockFile(root), JSON.stringify({ pid: process.pid + 1, at: Date.now(), token: "other" }));
    a();
    expect(existsSync(lockFile(root))).toBe(true);
  });
});

describe("toUpdateState", () => {
  const ctx = { host: "h", current: "1.0.0", channel: "stable" as const, auto: false };
  it("shows waiting-idle and restarting phases distinctly, and rollback-unhealthy as not retryable", () => {
    expect(toUpdateState({ ...idleStatus(0), state: "waiting-idle", pendingIdle: true }, ctx)).toMatchObject({
      state: "installing",
      phase: "waiting-idle",
      pendingIdle: true,
    });
    expect(toUpdateState({ ...idleStatus(0), state: "restarting" }, ctx)).toMatchObject({ phase: "restarting" });
    expect(toUpdateState({ ...idleStatus(0), state: "failed", errorCode: "rollback-unhealthy", error: "x" }, ctx)?.error).toMatchObject({
      code: "rollback-unhealthy",
      retryable: false,
    });
    expect(toUpdateState({ ...idleStatus(0), state: "failed", errorCode: "checksum", error: "x" }, ctx)?.error?.retryable).toBe(true);
  });
  it("carries the version a rollback would restore, or null when there is none", () => {
    expect(toUpdateState(idleStatus(0), { ...ctx, previous: "0.9.0" })?.previous).toBe("0.9.0");
    expect(toUpdateState(idleStatus(0), ctx)?.previous).toBeNull();
  });
});

describe("toUpdateState for a blocked update", () => {
  const ctx = { host: "h", current: "1.0.0", channel: "stable" as const, auto: false };
  it("reads as not started, with what was busy, so an older console offers Update instead of spinning", () => {
    const s = toUpdateState({ ...idleStatus(0), state: "waiting-idle", pendingIdle: true, blocked: "retries", waitingOn: [{ wolf: "wolfa" }] }, ctx)!;
    expect(s).toMatchObject({ state: "available", blocked: "retries", waitingOn: [{ wolf: "wolfa" }] });
    expect([s.phase, s.pendingIdle]).toEqual([undefined, undefined]);
  });
});
