// wolfpack-test: no-cache
import { chmodSync, lstatSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { roConfigBlock, roRemoteScript, writeRoConfig } from "./ro-account.js";

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIabc wolf-ro";

describe("ro setup script", () => {
  it("installs a restricted forced-command key line and rejects non-ed25519 input", () => {
    expect(roRemoteScript(KEY)).toContain(`'restrict,command="/usr/local/sbin/wolfpack-ro-cmd" ${KEY}'`);
    expect(() => roRemoteScript("ssh-ed25519 AAA'; rm -rf /")).toThrow();
  });
});

describe("ro ssh config", () => {
  it("replaces its block, keeps the user's config and mode, backs up once and adds the quoted Include once", () => {
    const home = mkdtempSync(join(tmpdir(), "ro-"));
    mkdirSync(join(home, ".ssh"));
    const uc = join(home, ".ssh", "config");
    writeFileSync(uc, "Host x\n  User y\n");
    chmodSync(uc, 0o640);
    writeRoConfig(home, "h1", roConfigBlock("h1", "1.2.3.4", "/k1"));
    writeRoConfig(home, "h1", roConfigBlock("h1", "1.2.3.4", "/k2"));
    writeRoConfig(home, "h2", roConfigBlock("h2", "5.6.7.8", "/k3"));
    const cfg = readFileSync(join(home, ".wolfpack", "ssh", "config"), "utf8");
    expect(cfg.match(/^Host h1-ro$/gm)).toHaveLength(1);
    expect(cfg).toContain("IdentityFile /k2");
    expect(cfg).not.toContain("/k1");
    expect(cfg).toContain("Host h2-ro");
    expect(cfg).toContain("User wolfpack-ro\n  IdentityFile /k2\n  IdentitiesOnly yes\n  BatchMode yes");
    const user = readFileSync(uc, "utf8");
    expect(user).toBe(`Include "${join(home, ".wolfpack", "ssh", "config")}"\nHost x\n  User y\n`);
    expect(statSync(uc).mode & 0o777).toBe(0o640);
    expect(readFileSync(join(home, ".ssh", "config.wolfpack.bak"), "utf8")).toBe("Host x\n  User y\n");
  });
  it("keeps a symlinked user config a symlink and edits its target", () => {
    const home = mkdtempSync(join(tmpdir(), "ro-"));
    mkdirSync(join(home, ".ssh"));
    writeFileSync(join(home, "real-config"), "Host z\n");
    symlinkSync(join(home, "real-config"), join(home, ".ssh", "config"));
    writeRoConfig(home, "h1", roConfigBlock("h1", "1.2.3.4", "/k1"));
    expect(lstatSync(join(home, ".ssh", "config")).isSymbolicLink()).toBe(true);
    const real = readFileSync(join(home, "real-config"), "utf8");
    expect(real).toContain("Host z\n");
    expect(real).toContain("Include ");
  });
});
