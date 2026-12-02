import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { packFile, registryFile } from "./layout.js";
import { readPack, writePack } from "./pack-file.js";
import { importRegistryToPack } from "./pack-import.js";

const ID = { packId: "demo", name: "Demo pack", owner: "owner" };

const REGISTRY = {
  version: 1,
  hosts: [{ name: "hub-host", address: "10.0.0.1", notes: "the box" }, { name: "mac" }],
  wolves: [
    { name: "alpha", host: "mac", domains: ["acme", "personal"], tools: ["coding"], workspace: "/work/alpha", tiers: { fast: { model: "haiku-x" } }, status: "active" },
    { name: "ranger", host: "gone-host", domains: [], tools: [], status: "retired" },
  ],
  domains: [{ name: "acme", label: "Acme", created: "2026-01-02" }, { name: "personal", color: "amber" }],
  subscriptions: [
    { wolf: "alpha", domain: "acme" },
    { wolf: "alpha", domain: "personal" },
  ],
};

function dataDirWith(registry: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "pack-import-"));
  mkdirSync(join(dir, "registry"), { recursive: true });
  writeFileSync(registryFile(dir), typeof registry === "string" ? registry : JSON.stringify(registry));
  return dir;
}

describe("importRegistryToPack", () => {
  it("builds a pack that loads: machines, wolves (retired kept), reads, roles, workspaces; the cwd stays out", async () => {
    const dir = dataDirWith(REGISTRY);
    const registryBefore = readFileSync(registryFile(dir), "utf8");
    const res = await importRegistryToPack(dir, ID);
    expect(res).toMatchObject({ status: "imported", machines: 3, wolves: 2, workspaces: 2, localCwd: { alpha: "/work/alpha" }, danglingHosts: { ranger: "gone-host" } });
    expect(readFileSync(registryFile(dir), "utf8")).toBe(registryBefore);
    const pack = await readPack(dir);
    expect(pack?.revision).toBe(1);
    expect(pack?.machines["hub-host"]).toEqual({ roles: ["worker"], channel: "stable", address: "10.0.0.1", notes: "the box" });
    expect(pack?.wolves.alpha).toMatchObject({
      machine: "mac",
      status: "active",
      tools: ["coding"],
      tiers: { fast: { model: "haiku-x" } },
      reads: ["acme", "personal"],
      roles: { acme: "contributor", personal: "contributor" },
    });
    expect(JSON.stringify(pack?.wolves.alpha)).not.toContain("/work/alpha");
    expect(pack?.wolves.ranger).toMatchObject({ status: "retired", reads: [] });
    expect(pack?.wolves.ranger?.machine).toBe("gone-host");
    expect(pack?.machines["gone-host"]).toEqual({ roles: ["worker"], channel: "stable" });
    expect(pack?.workspaces).toEqual({ acme: { label: "Acme", created: "2026-01-02" }, personal: { color: "amber" } });
  });

  it("accepts a tier with an extra key, as the registry schema does", async () => {
    const reg = { ...REGISTRY, wolves: [{ name: "alpha", domains: [], tools: [], tiers: { fast: { model: "haiku-x", maxTokens: 2000 } }, status: "active" }] };
    const dir = dataDirWith(reg);
    expect((await importRegistryToPack(dir, ID)).status).toBe("imported");
    expect((await readPack(dir))!.wolves.alpha!.tiers).toEqual({ fast: { model: "haiku-x", maxTokens: 2000 } });
  });

  it("a rerun leaves the pack bytes unchanged, and an edited pack is not overwritten", async () => {
    const dir = dataDirWith(REGISTRY);
    await importRegistryToPack(dir, ID);
    const first = readFileSync(packFile(dir), "utf8");
    expect(await importRegistryToPack(dir, ID)).toEqual({ status: "exists" });
    expect(readFileSync(packFile(dir), "utf8")).toBe(first);
    const edited = await writePack(dir, { ...(await readPack(dir))!, pack: { id: "mine", name: "Mine", owner: "owner" } });
    expect(edited.revision).toBe(2);
    expect(await importRegistryToPack(dir, ID)).toEqual({ status: "exists" });
    expect((await readPack(dir))?.pack.id).toBe("mine");
  });

  it("does nothing without a registry, and writes nothing for an invalid one", async () => {
    const empty = mkdtempSync(join(tmpdir(), "pack-import-"));
    expect(await importRegistryToPack(empty, ID)).toEqual({ status: "nothing" });
    const broken = dataDirWith({ ...REGISTRY, wolves: [{ name: "alpha", status: "weird" }] });
    await expect(importRegistryToPack(broken, ID)).rejects.toThrow(/registry.json invalid/);
    expect(await readPack(broken)).toBeUndefined();
    const notJson = dataDirWith("{nope");
    await expect(importRegistryToPack(notJson, ID)).rejects.toThrow(/not valid JSON/);
    expect(await readPack(notJson)).toBeUndefined();
  });

  it("two concurrent imports: exactly one imports, the other sees the pack, and the pack is valid", async () => {
    const dir = dataDirWith(REGISTRY);
    const results = await Promise.all([importRegistryToPack(dir, ID), importRegistryToPack(dir, ID)]);
    expect(results.map((r) => r.status).sort()).toEqual(["exists", "imported"]);
    expect((await readPack(dir))?.revision).toBe(1);
  });

  it("writePack continues the revision, and refuses a stale expectRevision", async () => {
    const dir = dataDirWith(REGISTRY);
    await importRegistryToPack(dir, ID);
    const pack = (await readPack(dir))!;
    await expect(writePack(dir, pack, { expectRevision: 0 })).rejects.toMatchObject({ code: "conflict" });
    expect((await writePack(dir, pack, { expectRevision: 1 })).revision).toBe(2);
    expect((await readPack(dir))?.revision).toBe(2);
  });
});
