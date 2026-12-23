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

  it("writeAtomic throws when the rename fails and leaves no tmp file behind", () => {
    const target = join(dir, "occupied");
    mkdirSync(target);
    expect(() => p.writeAtomic(target, "x\n")).toThrow();
    expect(readdirSync(dir)).toEqual(["occupied"]);
  });

  it("read throws ENOENT for a missing file", () => {
    expect(() => p.read(join(dir, "nope"))).toThrow(/ENOENT/);
  });

  it("releaseLock refuses to remove a lock held under a foreign nonce", () => {
    const l = join(dir, "x.lock");
    p.createLock(l, "n1");
    p.releaseLock(l, "other");
    expect(existsSync(l)).toBe(true);
  });

  it("ensureDir applies the mode to a new dir", () => {
    const d = join(dir, "s");
    p.ensureDir(d, 0o700);
    expect(mode(d)).toBe(0o700);
  });

  it("stat gives a bigint stamp and permissions the mode bits", () => {
    const f = join(dir, "s");
    writeFileSync(f, "abc", { mode: 0o640 });
    chmodSync(f, 0o640);
    const st = p.stat(f);
    expect(st.size).toBe(3n);
    expect(typeof st.ino).toBe("bigint");
    expect(p.permissions(f)).toBe(0o640);
  });
});
