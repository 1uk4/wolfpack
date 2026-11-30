import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = path.join(import.meta.dirname, "..", "deploy", "release", "deploy-release.sh");
const hostFiles = ["/var/log/deploy-release.log", "/run/deploy-release-hubd-host.lock"];

let tmp: string, home: string, root: string;
beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "deploy-release-")));
  home = path.join(tmp, "home");
  root = path.join(tmp, "opt");
  fs.mkdirSync(home);
  fs.mkdirSync(root);
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

// hubd needs no Linux user, and --dry-run exits before the log, lock and download steps: nothing is written or fetched.
function run(env: Record<string, string>, extra: string[] = ["--dry-run"]) {
  const r = spawnSync("bash", [script, "hubd", "9.9.9", ...extra], {
    env: { PATH: process.env.PATH ?? "", HOME: home, ...env },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("deploy-release.sh owner overrides", () => {
  it("uses an https DEPLOY_BASE_URL for the download and touches nothing on the host", () => {
    const before = hostFiles.map((f) => fs.existsSync(f));
    const r = run({ DEPLOY_BASE_URL: "https://example.invalid/rel" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("download  https://example.invalid/rel/hubd/v9.9.9/hubd-v9.9.9-linux-x64.tar.gz");
    expect(hostFiles.map((f) => fs.existsSync(f))).toEqual(before);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it("uses DEPLOY_OPT_ROOT as the install prefix", () => {
    const r = run({ DEPLOY_TEST: "1", DEPLOY_OPT_ROOT: root }, []);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`no existing hubd install (${root}/wolfpack-hubd/current is missing)`);
  });

  it.skipIf(process.getuid?.() === 0 || process.platform !== "linux")("checks that DEPLOY_OPT_ROOT is root-owned outside test mode only", () => {
    const r = run({ DEPLOY_OPT_ROOT: root });
    expect(r.code).toBe(1);
    expect(r.err).toContain("DEPLOY_OPT_ROOT must be owned by root");
  });

  it("refuses a non-https DEPLOY_BASE_URL", () => {
    const r = run({ DEPLOY_BASE_URL: "http://example.invalid/rel" });
    expect(r.code).toBe(1);
    expect(r.err).toContain("DEPLOY_BASE_URL must start with https://");
  });

  it("refuses a relative or dotted DEPLOY_OPT_ROOT", () => {
    for (const bad of ["opt", "/opt/../etc"]) {
      const r = run({ DEPLOY_OPT_ROOT: bad });
      expect(r.code).toBe(1);
      expect(r.err).toContain("DEPLOY_OPT_ROOT must be an absolute path without ..");
    }
  });

  it("refuses a DEPLOY_OPT_ROOT with a newline, whitespace or //", () => {
    for (const bad of [`${root}\n/x`, `${root} x`, `${root}//x`]) {
      const r = run({ DEPLOY_OPT_ROOT: bad });
      expect(r.code).toBe(1);
      expect(r.err).toContain("DEPLOY_OPT_ROOT must not contain whitespace or //");
    }
  });

  it("refuses a DEPLOY_OPT_ROOT that is a symlink or not a directory", () => {
    const link = path.join(tmp, "optlink");
    fs.symlinkSync(root, link);
    for (const bad of [link, path.join(tmp, "missing")]) {
      const r = run({ DEPLOY_OPT_ROOT: bad });
      expect(r.code).toBe(1);
      expect(r.err).toContain("DEPLOY_OPT_ROOT must be an existing real directory");
    }
  });
});
