import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempRepo, parseManifest, rebuildWorkspace, type TempRepo, type WorkspaceManifest } from "./index.js";

let t: TempRepo;
let origin: string;
beforeEach(() => {
  t = makeTempRepo("src");
  t.git(["branch", "-m", "stable"]);
  origin = join(t.base, "origin.git");
  t.git(["clone", "-q", "--bare", t.dir, origin], t.base);
});
afterEach(() => t.cleanup());

const mk = (setup: unknown[] = [], env: string[] = []): WorkspaceManifest =>
  parseManifest(JSON.stringify({ name: "demo", origin, base: "stable", setup, env }));
const node = (code: string, extra: object = {}) => ({ run: ["node", "-e", code], ...extra });

describe("rebuildWorkspace", () => {
  it("clones, checks out the base and runs setup with keyStore env; logs to rebuild.log", async () => {
    const target = join(t.base, "ws");
    const events: string[] = [];
    const r = await rebuildWorkspace({
      manifest: mk([node("console.log('KEY='+process.env.MY_KEY); require('fs').writeFileSync('out.txt','x')", { name: "a" })], ["MY_KEY"]),
      targetDir: target, keyStore: (n) => (n === "MY_KEY" ? "v1" : undefined), onEvent: (e) => events.push(e.type),
    });
    expect(r.ok).toBe(true);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]).toMatchObject({ name: "a", code: 0, timedOut: false });
    expect(existsSync(join(target, "out.txt"))).toBe(true);
    expect(readFileSync(join(target, ".wolfpack", "rebuild.log"), "utf8")).toContain("KEY=v1");
    expect(events).toEqual(["clone", "checkout", "step-start", "step-end"]);
    expect(r.timeToUsableMs).toBeGreaterThanOrEqual(r.cloneMs);
  });

  it("kills a step that exceeds its timeout and marks it", async () => {
    const r = await rebuildWorkspace({ manifest: mk([node("setTimeout(()=>{},60000)", { timeoutSec: 0.3 }), node("0")]), targetDir: join(t.base, "ws") });
    expect(r.ok).toBe(false);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]!.timedOut).toBe(true);
  });

  it("lists a missing env key without failing", async () => {
    const r = await rebuildWorkspace({ manifest: mk([node("0")], ["NOPE_KEY"]), targetDir: join(t.base, "ws"), keyStore: () => undefined });
    expect(r.ok).toBe(true);
    expect(r.missingEnv).toEqual(["NOPE_KEY"]);
  });

  it("reuses an existing clone and picks up new upstream commits, not re-cloned", async () => {
    const target = join(t.base, "ws");
    await rebuildWorkspace({ manifest: mk(), targetDir: target });
    t.commitFile("new.txt", "n");
    t.git(["push", "-q", origin, "stable"]);
    const events: { type: string; reused?: boolean }[] = [];
    const second = await rebuildWorkspace({ manifest: mk(), targetDir: target, onEvent: (e) => events.push(e) });
    expect(second.ok).toBe(true);
    expect(events.find((e) => e.type === "clone")!.reused).toBe(true);
    expect(existsSync(join(target, "new.txt"))).toBe(true);
  });

  it("warns when the pnpm store is on another device", async () => {
    mkdirSync(join(t.base, "store"));
    const stat = (p: string) => ({ dev: p.includes("store") ? 2 : 1 });
    const r = await rebuildWorkspace({ manifest: mk(), targetDir: join(t.base, "ws"), storeDir: join(t.base, "store"), stat });
    expect(r.ok).toBe(true);
    expect(r.warnings.join("\n")).toMatch(/different filesystem/);
  });

  it("reports clearly when pnpm cannot be found", async () => {
    const r = await rebuildWorkspace({ manifest: mk([{ run: ["pnpm", "install", "--frozen-lockfile"] }]), targetDir: join(t.base, "ws"), findPnpm: () => null });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/pnpm not found/);
  });
});
