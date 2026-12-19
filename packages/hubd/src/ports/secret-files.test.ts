import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSecretFilesPort } from "./secret-files.js";

const p = createSecretFilesPort();
let dir = "";
const mode = (f: string) => statSync(f).mode & 0o777;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "secret-files-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("secret files port", () => {
  it("writeAtomic creates missing dirs, writes exact text at 0600, tightens a wider file and leaves no tmp", () => {
    const f = join(dir, "a", "b.json");
    p.writeAtomic(f, "one\n");
    expect(readFileSync(f, "utf8")).toBe("one\n");
    expect(mode(f)).toBe(0o600);
    chmodSync(f, 0o644);
    p.writeAtomic(f, "two\n");
    expect(readFileSync(f, "utf8")).toBe("two\n");
    expect(mode(f)).toBe(0o600);
    expect(readdirSync(join(dir, "a"))).toEqual(["b.json"]);
  });

  it("a failed rename throws and leaves a 0600 tmp named <file>.<pid>.<8 hex>.tmp", () => {
    const f = join(dir, "t");
    mkdirSync(f);
    expect(() => p.writeAtomic(f, "x")).toThrow();
    const tmps = readdirSync(dir).filter((n) => n.endsWith(".tmp"));
    expect(tmps).toHaveLength(1);
    expect(tmps[0]).toMatch(new RegExp(`^t\\.${process.pid}\\.[0-9a-f]{8}\\.tmp$`));
    expect(mode(join(dir, tmps[0]!))).toBe(0o600);
  });

  it("read throws ENOENT for a missing file", () => {
    expect(() => p.read(join(dir, "nope"))).toThrow(/ENOENT/);
  });

  it("the lock is exclusive at 0600 holding the nonce, and release removes it only for the same nonce", () => {
    const l = join(dir, "x.lock");
    p.createLock(l, "n1");
    expect(readFileSync(l, "utf8")).toBe("n1");
    expect(mode(l)).toBe(0o600);
    expect(() => p.createLock(l, "n2")).toThrow(/EEXIST/);
    p.releaseLock(l, "other");
    expect(existsSync(l)).toBe(true);
    p.releaseLock(l, "n1");
    expect(existsSync(l)).toBe(false);
  });

  it("ensureDir applies the mode to a new dir", () => {
    const d = join(dir, "s");
    p.ensureDir(d, 0o700);
    expect(mode(d)).toBe(0o700);
  });

  it("createExclusive writes 0600 once, keeps the first writer's file, and leaves no tmp", () => {
    const f = join(dir, "key.json");
    p.createExclusive(f, "first");
    p.createExclusive(f, "second");
    expect(readFileSync(f, "utf8")).toBe("first");
    expect(mode(f)).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["key.json"]);
  });

  it("stat gives a bigint stamp and permissions the mode bits", () => {
    const f = join(dir, "s");
    writeFileSync(f, "abc", { mode: 0o640 });
    chmodSync(f, 0o640);
    const st = p.stat(f);
    expect(st.size).toBe(3n);
    expect(typeof st.ino).toBe("bigint");
    expect(p.permissions(f)).toBe(0o640);
    expect(Math.floor(p.mtimeMs(f))).toBe(st.mtimeMs);
  });
});
