// wolfpack-test: no-cache
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { machineRoSetup } from "./machine-ro.js";

function homeWithKey() {
  const home = mkdtempSync(join(tmpdir(), "ro-"));
  mkdirSync(join(home, ".wolfpack", "keys"), { recursive: true });
  writeFileSync(join(home, ".wolfpack", "keys", "hub-ro"), "private");
  writeFileSync(join(home, ".wolfpack", "keys", "hub-ro.pub"), "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIabc hub-ro\n");
  return home;
}
const cfg = (home: string) => join(home, ".wolfpack", "ssh", "config");

describe("machine ro-setup", () => {
  it("dry-run prints the script, config and ops line and touches nothing", async () => {
    const home = mkdtempSync(join(tmpdir(), "ro-"));
    const out = await machineRoSetup("root@10.0.0.9", { name: "hub", dryRun: true, home });
    expect(out).toContain("Host hub-ro\n  HostName 10.0.0.9");
    expect(out).toContain("ssh hub-ro logs wolfd@<name> 200");
    expect(existsSync(cfg(home))).toBe(false);
  });
  it("refuses a target or alias starting with a dash before doing anything", async () => {
    const home = homeWithKey();
    const run = async () => {
      throw new Error("must not run");
    };
    await expect(machineRoSetup("-oProxyCommand=x", { name: "hub", home, run })).rejects.toThrow(/must start/);
    await expect(machineRoSetup("root@h", { name: "-x", home, run })).rejects.toThrow(/--name/);
  });
  it("rejects a target with two @ or a host:port target", async () => {
    const home = homeWithKey();
    const run = async () => {
      throw new Error("must not run");
    };
    await expect(machineRoSetup("a@b@c", { name: "hub", home, run })).rejects.toThrow(/more than one @/);
    await expect(machineRoSetup("root@h:2222", { name: "hub", home, run })).rejects.toThrow(/config/);
  });
  it("passes -- before the target and writes the config on success", async () => {
    const home = homeWithKey();
    let seen: string[] = [];
    await machineRoSetup("root@10.0.0.9", {
      name: "hub",
      home,
      run: async (args) => {
        seen = args;
        return 0;
      },
    });
    expect(seen.slice(-4)).toEqual(["--", "root@10.0.0.9", "sh", "-s"]);
    expect(readFileSync(cfg(home), "utf8")).toContain("Host hub-ro");
  });
  it("writes no config when the ssh run fails", async () => {
    const home = homeWithKey();
    await expect(machineRoSetup("root@10.0.0.9", { name: "hub", home, run: async () => 255 })).rejects.toThrow(/exit 255/);
    expect(existsSync(cfg(home))).toBe(false);
    expect(existsSync(join(home, ".ssh", "config"))).toBe(false);
  });
  it("names a missing .pub clearly", async () => {
    const home = homeWithKey();
    writeFileSync(join(home, ".wolfpack", "keys", "other-ro"), "private");
    await expect(machineRoSetup("root@h", { name: "other", home, run: async () => 0 })).rejects.toThrow(/other-ro\.pub is missing/);
  });
});
