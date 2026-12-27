import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The console release is a static export: setup.sh unpacks it and flips `current` (no service), the smoke checks the shell.
const setup = path.join(import.meta.dirname, "..", "deploy", "console", "setup.sh");
const smoke = path.join(import.meta.dirname, "..", "scripts", "smoke-console-release.sh");
let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "console-release-")));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function bundle(name: string, version: string, withIndex = true): string {
  const b = path.join(tmp, name);
  fs.mkdirSync(path.join(b, "app", "_next"), { recursive: true });
  if (withIndex) fs.writeFileSync(path.join(b, "app", "index.html"), "<!doctype html><html></html>");
  fs.writeFileSync(path.join(b, "VERSION"), version);
  return b;
}
const sh = (script: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync("bash", [script, ...args], { env: { PATH: process.env.PATH ?? "", SETUP_ROOT: path.join(tmp, "root"), ...env }, encoding: "utf8" });
const current = () => path.join(tmp, "root", "opt", "wolfpack-console", "current");

// setup.sh is a Linux host script (GNU mv -T): the install tests run where it does (CI); the smoke test runs anywhere.
describe.skipIf(process.platform !== "linux")("console release install", () => {
  it("unpacks the export, flips current, keeps the old one as previous and rolls back, with no service touched", () => {
    expect(sh(setup, ["install", "--bundle", bundle("b1", "1.0.0")]).status).toBe(0);
    expect(fs.readFileSync(path.join(current(), "index.html"), "utf8")).toContain("<html>");
    expect(sh(setup, ["install", "--bundle", bundle("b2", "1.0.1")]).status).toBe(0);
    expect(fs.readFileSync(path.join(current(), "VERSION"), "utf8")).toBe("1.0.1");
    expect(sh(setup, ["rollback"]).status).toBe(0);
    expect(fs.readFileSync(path.join(current(), "VERSION"), "utf8")).toBe("1.0.0");
    expect(fs.existsSync(path.join(tmp, "root", "etc"))).toBe(false); // no unit, env file or polkit rule
  });

  it("refuses a bundle without an index.html and leaves current unchanged", () => {
    expect(sh(setup, ["install", "--bundle", bundle("b1", "1.0.0")]).status).toBe(0);
    const r = sh(setup, ["install", "--bundle", bundle("bad", "1.0.1", false)]);
    expect(r.status).not.toBe(0);
    expect(fs.readFileSync(path.join(current(), "VERSION"), "utf8")).toBe("1.0.0");
  });
});

describe("console release smoke", () => {
  it("fails a bundle that lacks the #/pair route and passes one that has it", () => {
    const dir = path.join(bundle("s", "1.0.0"), "app");
    expect(sh(smoke, [dir], { HUBD_SMOKE_CLI: "/nonexistent" }).status).toBe(1);
    fs.writeFileSync(path.join(dir, "_next", "app.js"), 'route("/pair")');
    const ok = sh(smoke, [dir], { HUBD_SMOKE_CLI: "/nonexistent" });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("console smoke OK");
  });
});
