import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = path.join(import.meta.dirname, "..", "deploy", "release", "deploy-set.sh");
let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "deploy-set-")));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  const sh = (n: string, body: string) => fs.writeFileSync(path.join(bin, n), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  // stub systemctl: log every call; units always active. stub curl: prints $FAKE_HEALTH_CODE.
  sh("systemctl", `echo "systemctl $*" >> "${tmp}/calls"; exit 0`);
  // The hub serves /healthz (code only) and the console's index.html at / (code from FAKE_ROOT_CODE, body FAKE_ROOT_BODY, written to the -o file).
  sh(
    "curl",
    `out=/dev/null; url=""; while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; http*) url=$1 ;; esac; shift; done
case "$url" in */healthz) printf '%s' "\${FAKE_HEALTH_CODE:-200}" ;; *) printf '%s' "\${FAKE_ROOT_BODY-<!doctype html><html></html>}" > "$out"; printf '%s' "\${FAKE_ROOT_CODE:-200}" ;; esac`,
  );
  // stub installer: logs the component, flips <opt>/wolfpack-<c>/current to releases/new (previous = old current).
  sh(
    "installer",
    `c=$1; echo "install $*" >> "${tmp}/calls"; o="${tmp}/opt/wolfpack-$c"
if [ -d "$o" ]; then ln -sfn "$(readlink "$o/current")" "$o/previous"; ln -sfn "$o/releases/new" "$o/current"; fi; exit 0`,
  );
  for (const c of ["hubd", "workerd", "console"]) {
    const o = path.join(tmp, "opt", `wolfpack-${c}`);
    fs.mkdirSync(path.join(o, "releases", "old"), { recursive: true });
    fs.mkdirSync(path.join(o, "releases", "new"));
    fs.symlinkSync(path.join(o, "releases", "old"), path.join(o, "current"));
  }
  fs.mkdirSync(path.join(tmp, "etc"));
  fs.writeFileSync(path.join(tmp, "etc", "hubd.env"), "HUBD_PORT=3150\n");
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function run(env: Record<string, string> = {}, args: string[] = ["1.2.3", "--wolf", "alpha"]) {
  const r = spawnSync("bash", [script, ...args], {
    env: {
      PATH: `${path.join(tmp, "bin")}:${process.env.PATH ?? ""}`,
      DEPLOY_TEST: "1",
      DEPLOY_SET_INSTALLER: path.join(tmp, "bin", "installer"),
      DEPLOY_OPT_ROOT: path.join(tmp, "opt"),
      DEPLOY_SYSTEMCTL: path.join(tmp, "bin", "systemctl"),
      DEPLOY_ENV_DIR: path.join(tmp, "etc"),
      DEPLOY_SET_RETRY_SLEEP: "0",
      ...env,
    },
    encoding: "utf8",
  });
  const calls = fs.existsSync(path.join(tmp, "calls")) ? fs.readFileSync(path.join(tmp, "calls"), "utf8").split("\n").filter(Boolean) : [];
  return { code: r.status, out: r.stdout + r.stderr, calls };
}
const cur = (c: string) => path.basename(fs.readlinkSync(path.join(tmp, "opt", `wolfpack-${c}`, "current")));

describe("deploy-set.sh", () => {
  it("deploys hubd, then workerd and wolfd, then console", () => {
    const r = run();
    expect(r.code).toBe(0);
    expect(r.calls.filter((c) => c.startsWith("install ")).map((c) => c.split(" ").slice(1, 2)[0])).toEqual(["hubd", "workerd", "wolfd", "console"]);
  });

  it("swaps hubd back to its previous release, restarts it and stops when /healthz is not 200", () => {
    const r = run({ FAKE_HEALTH_CODE: "401" });
    expect(r.code).toBe(3);
    expect(cur("hubd")).toBe("old");
    expect(r.calls).toContain("systemctl restart hubd.service");
    expect(r.calls.filter((c) => c.startsWith("install "))).toEqual(["install hubd 1.2.3"]); // workerd, wolfd and console never touched
    expect(cur("workerd")).toBe("old");
  });

  it("checks the console by GET / answering html on the hub, not by a console service", () => {
    const r = run();
    expect(r.code).toBe(0);
    expect(r.calls).not.toContain("systemctl is-active --quiet console.service");
  });

  it("swaps the console back without restarting any unit when the hub does not serve html at /", () => {
    const r = run({ FAKE_ROOT_BODY: "" });
    expect(r.code).toBe(3);
    expect(cur("console")).toBe("old");
    expect(r.calls).not.toContain("systemctl restart console.service");
    expect(cur("hubd")).toBe("new"); // earlier steps stay deployed
  });
});
