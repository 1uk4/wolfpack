import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWolfConfig } from "@wolfpack/engine";
import { createHubServer, createTokenStore, type HubServer } from "@wolfpack/hubd";
import type { PackFile } from "@wolfpack/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { packSeeder } from "../../../hubd/src/testing/pack-seed.js";
import { applyPack } from "./pack-apply.js";

const dirs: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("a new wolf's memory", () => {
  it("is on for a wolf created with a domain, follows an explicit caller value, and stays off otherwise", async () => {
    const dir = mkdtempSync(join(tmpdir(), "new-wolf-memory-"));
    dirs.push(dir);
    const dataDir = join(dir, "hub");
    const hub = await createHubServer({ dataDir, port: 0, kbPollMs: 0, kbSettleMs: -1 });
    hubs.push(hub);
    const store = createTokenStore(dataDir);
    const op = store.redeem(store.mintPairingCode({ kind: "console" }).code, "op", "console");
    store.setOwner(op.tokenId, true);
    const auth = { Authorization: `Bearer ${op.token}` };
    const seed = packSeeder(hub.url, auth);
    await seed.must(seed.machine("mac", { roles: ["worker"] }), "machine");
    for (const w of ["acme", "beta"]) await seed.must(seed.workspace(w), w);

    await seed.must(seed.wolf("howler", { host: "mac", domain: "acme" }), "howler");
    await seed.must(seed.wolf("muted", { host: "mac", domain: "acme", runtime: { subagents: 2, memory: { live: false } } }), "muted");
    await seed.must(seed.wolf("two", { host: "mac", domain: "beta", roles: { acme: "reader" } }), "two");
    await seed.must(seed.wolf("loner", { host: "mac" }), "loner");
    const { pack } = (await (await fetch(`${hub.url}/v1/pack`, { headers: auth })).json()) as { pack: PackFile };

    const extensions = join(dir, "extensions");
    mkdirSync(join(extensions, "wolfpack-memory"), { recursive: true });
    writeFileSync(join(extensions, "wolfpack-memory", "index.js"), "module.exports = {};\n");
    const wolvesDir = join(dir, "wolves");
    const existing = join(dir, "existing.yaml");
    writeFileSync(existing, "name: existing\nworkspaces: [acme]\nextensions: [memory]\n");
    await applyPack({
      host: { wolves: () => [], restart: async () => {} },
      stateDir: dir,
      pack,
      prev: undefined,
      provision: { wolvesDir, defaultMachine: "mac", add: () => {}, extensionsDir: extensions },
    });
    const load = (name: string) => loadWolfConfig(join(wolvesDir, name, "wolf.yaml")).config;

    expect(existsSync(join(wolvesDir, "howler", "den", "extensions", "wolfpack-memory", "index.js"))).toBe(true);
    expect(load("howler").extensions).toEqual(["memory"]);
    expect(load("howler").memory.live).toBe(true);
    expect(load("two").memory).toMatchObject({ live: true, defaultDomain: "beta" });
    expect(load("muted").memory.live).toBe(false);
    expect(load("muted").subagents).toEqual({ maxRunning: 2 });
    expect(load("loner").memory.live).toBe(false);
    expect(loadWolfConfig(existing).config.memory.live).toBe(false);
  });
});
