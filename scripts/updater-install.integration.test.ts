import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = path.join(import.meta.dirname, "..", "deploy", "auto-update", "install-updater.sh");
const lib = path.join(import.meta.dirname, "..", "deploy", "auto-update", "updater-lib.sh");
const UNITS = [
  "wolfpack-auto-update-now.service",
  "wolfpack-auto-update-now@.service",
  "wolfpack-auto-update-retry.service",
  "wolfpack-auto-update-retry@.service",
];
let tmp: string;
beforeEach(() => (tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "updater-install-")))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function bundle(tag: string) {
  const src = path.join(tmp, `src-${tag}`);
  fs.mkdirSync(src, { recursive: true });
  for (const f of ["auto-update.mjs", "release-components.json", "deploy-release.sh", "50-workerd-wolves.rules"])
    fs.writeFileSync(path.join(src, f), `${f} ${tag}\n`);
  for (const u of UNITS) fs.writeFileSync(path.join(src, u), `ExecStart=@NODE@ ${u} ${tag}\n`);
  fs.copyFileSync(lib, path.join(src, "updater-lib.sh"));
  return src;
}
/** Host paths all point into tmp; systemctl is a stub that logs its argv (a system boundary). */
function hostEnv() {
  const units = path.join(tmp, "systemd");
  fs.mkdirSync(units, { recursive: true });
  const ctl = path.join(tmp, "systemctl");
  fs.writeFileSync(ctl, `#!/bin/sh\necho "$@" >> "${tmp}/systemctl.log"\n`, { mode: 0o755 });
  return {
    WOLFPACK_UNIT_DIR: units,
    WOLFPACK_SYSTEMCTL: ctl,
    WOLFPACK_NODE: "/opt/node/bin/node",
    WOLFPACK_OLD_CONSOLE_RULE: path.join(tmp, "50-console-restart.rules"),
    WOLFPACK_SUBSCRIPTION_DIR: path.join(tmp, "sub"),
  };
}
const install = (src: string, dest: string, rulesTarget?: string) =>
  spawnSync("bash", [script, src, dest, rulesTarget ?? path.join(tmp, "rules.d", "50-workerd-wolves.rules")], {
    encoding: "utf8",
    env: { ...process.env, ...hostEnv() },
  });
const reloads = () =>
  fs.existsSync(path.join(tmp, "systemctl.log"))
    ? fs
        .readFileSync(path.join(tmp, "systemctl.log"), "utf8")
        .split("\n")
        .filter((l) => l === "daemon-reload").length
    : 0;

describe("install-updater.sh", () => {
  it("puts the release's updater files in place and keeps the previous set in <dest>.prev", () => {
    const dest = path.join(tmp, "wolfpack-auto-update");
    expect(install(bundle("v1"), dest).status).toBe(0);
    expect(fs.readFileSync(path.join(dest, "auto-update.mjs"), "utf8")).toBe("auto-update.mjs v1\n");
    expect(fs.statSync(path.join(dest, "deploy-release.sh")).mode & 0o111).not.toBe(0);
    expect(install(bundle("v2"), dest).status).toBe(0);
    expect(fs.readFileSync(path.join(dest, "auto-update.mjs"), "utf8")).toBe("auto-update.mjs v2\n");
    expect(fs.readFileSync(`${dest}.prev/auto-update.mjs`, "utf8")).toBe("auto-update.mjs v1\n");
  });

  it("changes nothing when a file is missing from the release", () => {
    const dest = path.join(tmp, "wolfpack-auto-update");
    install(bundle("v1"), dest);
    const bad = bundle("v2");
    fs.rmSync(path.join(bad, "release-components.json"));
    expect(install(bad, dest).status).not.toBe(0);
    expect(fs.readFileSync(path.join(dest, "auto-update.mjs"), "utf8")).toBe("auto-update.mjs v1\n");
  });
});

describe("install-updater.sh polkit rule", () => {
  it("writes the release's rule to the target, replaces a different one, and leaves an identical one untouched", () => {
    const dest = path.join(tmp, "wolfpack-auto-update");
    const target = path.join(tmp, "rules.d", "50-workerd-wolves.rules");
    expect(install(bundle("v1"), dest, target).status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe("50-workerd-wolves.rules v1\n");
    const before = fs.statSync(target).ino;
    expect(install(bundle("v1"), path.join(tmp, "d2"), target).status).toBe(0);
    expect(fs.statSync(target).ino).toBe(before);
    expect(install(bundle("v2"), path.join(tmp, "d3"), target).status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe("50-workerd-wolves.rules v2\n");
  });

  it("still installs the updater when the rule target cannot be written", () => {
    const dest = path.join(tmp, "wolfpack-auto-update");
    const blocker = path.join(tmp, "not-a-dir");
    fs.writeFileSync(blocker, "x");
    const r = install(bundle("v1"), dest, path.join(blocker, "50.rules"));
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(dest, "auto-update.mjs"))).toBe(true);
  });
});

describe("install-updater.sh update units", () => {
  it("writes the four update units with the host's node, and reloads systemd only when one changed", () => {
    const units = path.join(tmp, "systemd");
    expect(install(bundle("v1"), path.join(tmp, "d1")).status).toBe(0);
    expect(fs.readFileSync(path.join(units, "wolfpack-auto-update-retry@.service"), "utf8")).toBe(
      "ExecStart=/opt/node/bin/node wolfpack-auto-update-retry@.service v1\n",
    );
    expect(UNITS.filter((u) => !fs.existsSync(path.join(units, u)))).toEqual([]);
    expect(reloads()).toBe(1);
    const again = install(bundle("v1"), path.join(tmp, "d2"));
    expect(again.stdout).not.toContain("systemd");
    expect(reloads()).toBe(1);
    expect(install(bundle("v2"), path.join(tmp, "d3")).status).toBe(0);
    expect(fs.readFileSync(path.join(units, "wolfpack-auto-update-now.service"), "utf8")).toBe(
      "ExecStart=/opt/node/bin/node wolfpack-auto-update-now.service v2\n",
    );
    expect(reloads()).toBe(2);
  });

  it("ships and installs every unit name the polkit rule allows", () => {
    const rule = fs.readFileSync(path.join(path.dirname(script), "50-workerd-wolves.rules"), "utf8");
    const m = /\^wolfpack-auto-update-\((\w+(?:\|\w+)*)\)(?:\[@\]|\(@\(([\w|]+)\)\)\?)?/.exec(rule);
    expect(m).not.toBeNull();
    const kinds = m![1].split("|");
    const allowed = kinds.flatMap((k) => [`wolfpack-auto-update-${k}.service`, `wolfpack-auto-update-${k}@.service`]);
    expect(allowed.filter((u) => !UNITS.includes(u))).toEqual([]); // the rule never allows a template the updater does not install
    expect(UNITS.filter((u) => !allowed.includes(u))).toEqual([]);
    const build = fs.readFileSync(path.join(import.meta.dirname, "release-build.sh"), "utf8");
    expect(build).toContain("wolfpack-auto-update-{now,retry}{,@}.service"); // shipped in the hubd/workerd bundles
    expect(install(bundle("v1"), path.join(tmp, "d1")).status).toBe(0);
    expect(allowed.filter((u) => !fs.existsSync(path.join(tmp, "systemd", u)))).toEqual([]);
  });

  it("removes the dead console-user polkit rule", () => {
    const old = path.join(tmp, "50-console-restart.rules");
    fs.writeFileSync(old, "old\n");
    expect(install(bundle("v1"), path.join(tmp, "d1")).status).toBe(0);
    expect(fs.existsSync(old)).toBe(false);
  });
});
