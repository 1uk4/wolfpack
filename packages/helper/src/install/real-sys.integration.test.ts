import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { realSys } from "./real-sys.js";

describe("running a program as root", () => {
  it("gives it no input from the admin's terminal, and no pipe back when its output is not wanted", () => {
    expect(realSys.run("readlink", ["/proc/self/fd/0"]).stdout).toBe("/dev/null\n");
    expect(realSys.run("readlink", ["/proc/self/fd/0"], true)).toEqual({ status: 0, stdout: "" });
  });
});

describe("locking as root", () => {
  it("creates a file closed to others only where nothing is, following no link", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wfh-create-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "install.lock");
    realSys.create(file, 0o600);
    expect(lstatSync(file).mode & 0o7777).toBe(0o600);
    writeFileSync(file, "kept");
    realSys.create(file, 0o600);
    expect(readFileSync(file, "utf8")).toBe("kept");
    const link = path.join(dir, "link");
    symlinkSync(path.join(dir, "elsewhere"), link);
    realSys.create(link, 0o600);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(() => lstatSync(path.join(dir, "elsewhere"))).toThrow(/ENOENT/);
  });

  it("holds a lock until it lets go", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wfh-lock-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "install.lock");
    const release = await realSys.lock(file, 1);
    expect(release).toBeTypeOf("function");
    expect(await realSys.lock(file, 1)).toBe("busy");
    (release as () => void)();
    const again = await realSys.lock(file, 5);
    expect(again).toBeTypeOf("function");
    (again as () => void)();
  });
});
