// wolfpack-test: no-cache
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({ afterStaleRead: undefined as undefined | (() => void) }));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  return {
    ...real,
    readFileSync: ((p: string, ...rest: unknown[]) => {
      const out = (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
      if (hook.afterStaleRead && String(p).endsWith(`${path.sep}lock`)) {
        const h = hook.afterStaleRead;
        hook.afterStaleRead = undefined;
        h();
      }
      return out;
    }) as typeof real.readFileSync,
  };
});
const { acquireLock, lockFile } = await import("./status.js");

let root = "";
beforeEach(() => void (root = mkdtempSync(path.join(tmpdir(), "lock-race-"))));
afterEach(() => {
  hook.afterStaleRead = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe("lock takeover", () => {
  it("a contender that replaces the stale lock while we take it over keeps it: we back off and do not delete theirs", () => {
    mkdirSync(path.join(root, "update"), { recursive: true });
    writeFileSync(lockFile(root), JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
    const theirs = JSON.stringify({ pid: process.pid, at: Date.now(), token: "contender" });
    hook.afterStaleRead = () => {
      rmSync(lockFile(root));
      writeFileSync(lockFile(root), theirs);
    };
    expect(acquireLock(root)).toBeUndefined();
    expect(existsSync(lockFile(root))).toBe(true);
    expect(readFileSync(lockFile(root), "utf8")).toBe(theirs);
  });
});
