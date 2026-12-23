import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { INSTALL_SCRIPT } from "./install-script.js";

/** A stand-in bundle: the real layout, with a bin/wolfpack that prints its arguments instead of joining. */
function fakeBundle(dir: string): string {
  const top = path.join(dir, "src", "wolfpack");
  fs.mkdirSync(path.join(top, "bin"), { recursive: true });
  fs.writeFileSync(path.join(top, "wolfpack.mjs"), "");
  fs.writeFileSync(path.join(top, "VERSION"), "9.9.9\n");
  fs.writeFileSync(path.join(top, "bin", "wolfpack"), '#!/bin/sh\necho "ran wolfpack $@"\n', { mode: 0o755 });
  const file = path.join(dir, "bundle.tar.gz");
  execFileSync("tar", ["-czf", file, "-C", path.join(dir, "src"), "wolfpack"]);
  return file;
}

function run(args: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-"));
  const script = path.join(dir, "install.sh");
  fs.writeFileSync(script, INSTALL_SCRIPT);
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const r = spawnSync("sh", [script, ...args], { encoding: "utf8", env: { ...process.env, HOME: home, WOLFPACK_HOME: path.join(home, "share") } });
  return { dir, home, out: r.stdout, err: r.stderr, status: r.status };
}

describe("GET /v1/install script", () => {
  it("is valid POSIX sh", () => {
    const f = path.join(os.tmpdir(), `install-syntax-${process.pid}.sh`);
    fs.writeFileSync(f, INSTALL_SCRIPT);
    expect(spawnSync("sh", ["-n", f]).status).toBe(0);
    fs.rmSync(f);
  });

  it("asks for --hub and --code", () => {
    const r = run(["--hub", "https://h"]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("usage: curl -fsSL");
  });

  it("installs a local bundle without root and hands the hub and code to `wolfpack join`", () => {
    const dir0 = fs.mkdtempSync(path.join(os.tmpdir(), "install-b-"));
    const bundle = fakeBundle(dir0);
    const r = run(["--hub", "https://hub.ts.net", "--code", "machine:abc", "--bundle-file", bundle]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("ran wolfpack join https://hub.ts.net --code machine:abc");
    expect(fs.readFileSync(path.join(r.home, "share", "wolfpack", "VERSION"), "utf8")).toBe("9.9.9\n");
    expect(fs.statSync(path.join(r.home, ".local", "bin", "wolfpack")).mode & 0o111).not.toBe(0);
  });

  it("fails clearly when the bundle cannot be downloaded", () => {
    const r = run(["--hub", "https://h", "--code", "c", "--bundle-url", "http://127.0.0.1:9/none.tar.gz"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("could not download the wolfpack bundle");
  });
});
