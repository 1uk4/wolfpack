import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRegistry } from "../../registry.js";
import { readPack } from "../../pack-file.js";
import { packFile } from "../../layout.js";
import type { CutoverContext } from "../types.js";
import { packImport } from "./pack-import.js";
import { packIdentity } from "./pack-identity.js";
import { workImport } from "./work-import.js";
import { kbBackfill } from "./kb-backfill.js";

const REGISTRY = {
  version: 1,
  hosts: [{ name: "box", address: "10.0.0.1" }],
  wolves: [{ name: "alpha", host: "box", domains: ["acme"], tools: [], status: "active" }],
  domains: [{ name: "acme", label: "Acme" }],
  subscriptions: [{ wolf: "alpha", domain: "acme" }],
};

function rig(opts: { tokens?: object[]; registry?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "cutover-pw-"));
  const hubData = join(root, "hub");
  const backupDir = join(root, "backup");
  mkdirSync(join(hubData, "auth"), { recursive: true });
  mkdirSync(backupDir, { recursive: true });
  if (opts.registry !== false) {
    mkdirSync(join(hubData, "registry"), { recursive: true });
    writeFileSync(join(hubData, "registry", "registry.json"), JSON.stringify(REGISTRY));
  }
  writeFileSync(join(hubData, "auth", "tokens.json"), JSON.stringify({ tokens: opts.tokens ?? [{ id: "t1", label: "phone", kind: "console", owner: "casey" }], pairings: [] }));
  const ctx: CutoverContext = { hubData, backupDir, log: () => {}, options: {} };
  return { root, ctx };
}

describe("pack import + identity", () => {
  it("a fresh data dir gets id, name, owner, models and the imported machines; the real registry start keeps it", async () => {
    const { root, ctx } = rig();
    const models = join(root, "models.yaml");
    writeFileSync(models, "models:\n  main: { provider: acme, model: big }\n");
    ctx.options = { modelsFrom: models };
    await packImport.run(ctx);
    await packIdentity.run(ctx);
    const p = await readPack(ctx.hubData);
    expect(p?.pack).toEqual({ id: "home", name: "Home pack", owner: "casey" });
    expect(p?.models).toEqual({ main: { provider: "acme", model: "big" } });
    expect(Object.keys(p?.machines ?? {})).toEqual(["box"]);
    expect(Object.keys(p?.wolves ?? {})).toEqual(["alpha"]);
    expect(existsSync(join(ctx.hubData, "registry", "registry.json"))).toBe(true);
    expect((await packImport.check(ctx)).state).toBe("done");
    expect((await packIdentity.check(ctx)).state).toBe("done");
    // The hub's first start must not replace our identity.
    const reg = createRegistry({ dataDir: ctx.hubData, handOff: async () => ({ reassigned: [], released: [] }), log: () => {} });
    await reg.idle();
    const after = await readPack(ctx.hubData);
    expect(after?.pack).toEqual({ id: "home", name: "Home pack", owner: "casey" });
    expect(after?.models).toEqual({ main: { provider: "acme", model: "big" } });
  });

  it("flags override id and name; no models file leaves models out and lists it on the checklist", async () => {
    const { ctx } = rig({ registry: false });
    ctx.options = { packId: "demo", packName: "Demo" };
    await packIdentity.run(ctx);
    const p = await readPack(ctx.hubData);
    expect(p?.pack).toEqual({ id: "demo", name: "Demo", owner: "casey" });
    expect(p?.models).toBeUndefined();
    const list = readFileSync(join(ctx.backupDir, "checklist.d", "pack-identity.md"), "utf8");
    expect(list).toContain("- Add a `models:` block");
    expect(list).toContain("  - phone");
  });

  it("an existing pack.yaml keeps its fields; only missing models are filled", async () => {
    const { root, ctx } = rig({ registry: false });
    mkdirSync(join(ctx.hubData, "pack"), { recursive: true });
    writeFileSync(packFile(ctx.hubData), "version: 1\nrevision: 4\npack: { id: mine, name: Mine, owner: kim }\n");
    const models = join(root, "m.yaml");
    writeFileSync(models, "main: { model: big }\n");
    ctx.options = { modelsFrom: models, packId: "other", owner: "zed" };
    await packIdentity.run(ctx);
    const p = await readPack(ctx.hubData);
    expect(p?.pack).toEqual({ id: "mine", name: "Mine", owner: "kim" });
    expect(p?.models).toEqual({ main: { model: "big" } });
  });

  it("refuses when tokens disagree on the owner, and when none exist", async () => {
    const a = rig({ tokens: [{ id: "1", kind: "console", owner: "a" }, { id: "2", kind: "console", owner: "b" }] });
    await expect(packImport.run(a.ctx)).rejects.toThrow(/disagree/);
    const b = rig({ tokens: [] });
    await expect(packImport.run(b.ctx)).rejects.toThrow(/--owner/);
  });
});

describe("work-import + kb-backfill steps", () => {
  const created = (id: string) => JSON.stringify({ type: "work.created", id, at: "2026-10-01T00:00:00Z", kind: "task", domain: "wolfpack", title: "t", assignee: "howler", stage: "plan" });
  function legacy(root: string, badFile: boolean) {
    const domains = join(root, "legacy", "domains");
    mkdirSync(join(domains, "wolfpack", "work"), { recursive: true });
    if (badFile) writeFileSync(join(domains, "wolfpack", "work", "work-wolfpack-BBBBBBB.md"), "not frontmatter at all");
    const ledger = join(root, "legacy", "work-events.jsonl");
    writeFileSync(ledger, created("work-wolfpack-AAAAAAA") + "\n");
    return { domains, ledger };
  }

  it("refuses on a skipped file and appends nothing", async () => {
    const { root, ctx } = rig();
    const l = legacy(root, true);
    ctx.options = { workFromDomains: l.domains, workFromLedger: l.ledger };
    await expect(workImport.run(ctx)).rejects.toThrow(/skipped/);
    expect(existsSync(join(ctx.hubData, "ledger", "work-events.jsonl"))).toBe(false);
    expect(existsSync(join(ctx.backupDir, "work-import.json"))).toBe(false);
  });

  it("applies once, records the epoch marker, and the second check is done", async () => {
    const { root, ctx } = rig();
    const l = legacy(root, false);
    ctx.options = { workFromDomains: l.domains, workFromLedger: l.ledger };
    expect((await workImport.check(ctx)).state).toBe("pending");
    await workImport.run(ctx);
    const m = JSON.parse(readFileSync(join(ctx.backupDir, "work-import.json"), "utf8"));
    expect(m.eventsAppended).toBe(1);
    expect(m.epochAfter).toMatch(/^[0-9a-f]{8}$/);
    expect(m.epochAfter).not.toBe(m.epochBefore);
    expect(readFileSync(join(ctx.hubData, "work-epoch"), "utf8").trim()).toBe(m.epochAfter);
    expect(readFileSync(join(ctx.hubData, "ledger", "work-events.jsonl"), "utf8")).toContain("work-wolfpack-AAAAAAA");
    expect((await workImport.check(ctx)).state).toBe("done");
  });

  it("imports in place from the old hub layout by default, leaving the files and a second run adding nothing", async () => {
    const { root, ctx } = rig();
    const l = legacy(root, false);
    const itemFile = join(ctx.hubData, "kb", "base", "domains", "wolfpack", "work", "work-wolfpack-CCCCCCC.md");
    mkdirSync(join(ctx.hubData, "kb", "base", "domains", "wolfpack", "work"), { recursive: true });
    mkdirSync(join(ctx.hubData, "ledger"), { recursive: true });
    writeFileSync(itemFile, ["---", "id: work-wolfpack-CCCCCCC", "nodeType: work", "kind: task", "domain: wolfpack", 'title: "t"', "stage: plan", "assignee: howler", "created: 2026-10-01", "updated: 2026-10-01", "---", "", "# t", ""].join("\n"));
    cpSync(l.ledger, join(ctx.hubData, "ledger", "events.jsonl")); // the older ledger name is accepted
    const before = readFileSync(itemFile, "utf8");
    expect((await workImport.check(ctx)).state).toBe("pending");
    await workImport.run(ctx);
    expect(readFileSync(itemFile, "utf8")).toBe(before);
    const ledger = readFileSync(join(ctx.hubData, "ledger", "work-events.jsonl"), "utf8");
    expect(ledger).toContain("work-wolfpack-AAAAAAA");
    expect(ledger).toContain("work-wolfpack-CCCCCCC"); // seeded from the file-only item
    expect((await workImport.check(ctx)).state).toBe("done");
  });

  it("refuses without a legacy source unless --skip-work-import", async () => {
    const { ctx } = rig();
    expect(() => workImport.check(ctx)).toThrow(/--skip-work-import/);
    ctx.options = { skipWorkImport: true };
    expect(await workImport.check(ctx)).toMatchObject({ state: "done" });
  });

  it("kb-backfill is not needed without its inputs", async () => {
    const { ctx } = rig();
    expect(await kbBackfill.check(ctx)).toEqual({ state: "done", detail: "not needed" });
  });
});
