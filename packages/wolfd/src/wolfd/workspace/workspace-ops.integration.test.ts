import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempRepo, type TempRepo } from "@wolfpack/workspaces";
import type { WorkspaceEvent } from "@wolfpack/protocol";
import { createBranchIndex } from "@wolfpack/workspaces";
import { createWorkspaceApiState } from "./workspace-api.js";
import { createWorkspaceOps, type WorkspaceOps } from "./workspace-ops.js";

let repo: TempRepo;
let origin: string;
let events: WorkspaceEvent[];
let ops: WorkspaceOps;
let idx: ReturnType<typeof createBranchIndex>;
let wsRoot: string;
beforeEach(() => {
  repo = makeTempRepo("demo");
  repo.git(["branch", "-m", "stable"]);
  origin = join(repo.base, "origin.git");
  repo.git(["clone", "-q", "--bare", repo.dir, origin], repo.base);
  wsRoot = join(repo.base, "wsroot");
  events = [];
  idx = createBranchIndex({ owners: () => [], graceMs: 0 });
  ops = createWorkspaceOps({
    api: () => ({ changes: undefined, branches: idx, roots: () => [repo.dir], ownsThread: () => false, state: createWorkspaceApiState() }),
    den: repo.base,
    workspacesRoot: wsRoot,
    storeDir: join(wsRoot, ".store"),
    keyStore: (n) => (n === "MY_KEY" ? "secret-value" : undefined),
    emit: (e) => events.push(e),
    validateOrigin: () => true,
    gitAllowProtocol: "file:https:git",
  });
});
afterEach(() => {
  ops.close();
  idx.close();
  repo.cleanup();
});

const commitManifest = (setup: unknown[] = [], env: string[] = []) =>
  repo.commitFile(".wolfpack/workspace.yaml", JSON.stringify({ name: "demo", origin, base: "stable", setup, env }), "manifest");
const touch = (file: string) => ({ run: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(file)}, 'ran')`], name: "touch" });

describe("cleanup routes", () => {
  it("plans then applies, and a spent token is refused", async () => {
    const p = join(repo.dir, "feat-x");
    repo.git(["worktree", "add", "-q", "-b", "feat/x", p]);
    const plan = await ops.cleanupPlan({ root: repo.dir });
    expect(plan.items.find((i) => i.path === p)?.action).toBe("remove-worktree+branch");
    expect(plan.expiresAt).toBeGreaterThan(Date.now());
    const done = await ops.cleanupApply({ root: repo.dir, token: plan.token, paths: [p] });
    expect(done.results).toMatchObject([{ path: p, ok: true, removedWorktree: true }]);
    expect(existsSync(p)).toBe(false);
    expect(readFileSync(join(repo.base, "cleanup.log"), "utf8")).toContain("feat/x");
    const again = await ops.cleanupApply({ root: repo.dir, token: plan.token, paths: [p] });
    expect(again.results[0]?.ok).toBe(false);
  });

  it("refuses an expired token", async () => {
    let t = 1000;
    const slow = createWorkspaceOps({
      api: () => ({ changes: undefined, branches: idx, roots: () => [repo.dir], ownsThread: () => false, state: createWorkspaceApiState() }),
      workspacesRoot: wsRoot,
      keyStore: () => undefined,
      emit: () => {},
      now: () => t,
    });
    const p = join(repo.dir, "feat-y");
    repo.git(["worktree", "add", "-q", "-b", "feat/y", p]);
    const plan = await slow.cleanupPlan({ root: repo.dir });
    t += 61_000;
    const res = await slow.cleanupApply({ root: repo.dir, token: plan.token, paths: [p] });
    expect(res.results[0]).toMatchObject({ ok: false, reason: "plan token expired" });
    expect(existsSync(p)).toBe(true);
  });
});

describe("rebuild routes", () => {
  it("plan returns the digest and what will run, and executes nothing", async () => {
    const marker = join(repo.base, "planned.txt");
    commitManifest([touch(marker)], ["MY_KEY", "ABSENT"]);
    const plan = await ops.rebuildPlan({ root: repo.dir });
    expect(plan.manifest).toMatchObject({ name: "demo", origin, base: "stable", env: ["MY_KEY", "ABSENT"], setup: [{ name: "touch", timeoutSec: 600 }] });
    expect(plan.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.manifestRef).toMatch(/^\.wolfpack\/workspace\.yaml@[0-9a-f]{40}$/);
    expect(plan.targetDir).toBe(join(wsRoot, "demo-rebuild"));
    expect(plan.warnings.join("\n")).toContain("ABSENT");
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(plan.targetDir)).toBe(false);
  });

  it("refuses a start whose digest no longer matches the manifest", async () => {
    commitManifest();
    const plan = await ops.rebuildPlan({ root: repo.dir });
    commitManifest([touch(join(repo.base, "x"))]);
    await expect(ops.rebuildStart({ root: repo.dir, digest: plan.digest })).rejects.toMatchObject({
      code: "preview_stale",
      details: { reason: "digest_mismatch" },
    });
    expect(existsSync(join(wsRoot, "demo-rebuild"))).toBe(false);
  });

  it("runs a job to done with progress frames, step timing, the declared key only, and a log line without values", async () => {
    const out = join(repo.base, "env.txt");
    const step = { name: "env", run: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(out)}, String(process.env.MY_KEY))`] };
    commitManifest([step], ["MY_KEY", "ABSENT"]);
    const plan = await ops.rebuildPlan({ root: repo.dir });
    const { jobId } = await ops.rebuildStart({ root: repo.dir, digest: plan.digest });
    await ops.whenDone(jobId);
    const job = ops.rebuildJob(jobId);
    expect(job.result?.error).toBeUndefined();
    expect(job.state).toBe("done");
    expect(job.result).toMatchObject({ ok: true, missingEnv: ["ABSENT"], steps: [{ name: "env", code: 0 }] });
    expect(typeof job.result?.timeToUsableMs).toBe("number");
    expect(readFileSync(out, "utf8")).toBe("secret-value");
    const phases = events.filter((e) => e.type === "workspace.rebuild").map((e) => (e as { phase: string }).phase);
    expect(phases[0]).toBe("queued");
    expect(phases).toContain("step-start");
    expect(phases.at(-1)).toBe("done");
    const log = readFileSync(join(repo.base, "rebuild.log"), "utf8");
    expect(log).toContain(`job=${jobId} digest=${plan.digest}`);
    expect(log).toContain("ok=true");
    expect(log).not.toContain("secret-value");
  });

  it("answers 409 busy to a second rebuild of the same target", async () => {
    commitManifest([{ name: "slow", run: ["node", "-e", "setTimeout(()=>{}, 30000)"] }]);
    const plan = await ops.rebuildPlan({ root: repo.dir });
    const { jobId } = await ops.rebuildStart({ root: repo.dir, digest: plan.digest });
    await expect(ops.rebuildStart({ root: repo.dir, digest: plan.digest })).rejects.toMatchObject({ code: "busy" });
    ops.rebuildAbort(jobId);
    await ops.whenDone(jobId);
  });

  it("lets exactly one of two concurrent starts of the same target through", async () => {
    commitManifest([{ name: "slow", run: ["node", "-e", "setTimeout(()=>{}, 30000)"] }]);
    const plan = await ops.rebuildPlan({ root: repo.dir });
    const rs = await Promise.allSettled([ops.rebuildStart({ root: repo.dir, digest: plan.digest }), ops.rebuildStart({ root: repo.dir, digest: plan.digest })]);
    const ok = rs.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ jobId: string }>[];
    const bad = rs.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect(bad[0]!.reason).toMatchObject({ code: "busy" });
    ops.rebuildAbort(ok[0]!.value.jobId);
    await ops.whenDone(ok[0]!.value.jobId);
  });

  it("aborts a running job", async () => {
    commitManifest([{ name: "slow", run: ["node", "-e", "setTimeout(()=>{}, 30000)"] }]);
    const plan = await ops.rebuildPlan({ root: repo.dir });
    const { jobId } = await ops.rebuildStart({ root: repo.dir, digest: plan.digest });
    expect(ops.rebuildAbort(jobId)).toEqual({ aborted: true });
    await ops.whenDone(jobId);
    expect(ops.rebuildJob(jobId)).toMatchObject({ state: "aborted", result: { ok: false, error: "aborted" } });
    expect(events.at(-1)).toMatchObject({ type: "workspace.rebuild", phase: "aborted" });
  });

  it("never stores or emits a key value a failing step echoes", async () => {
    commitManifest([{ name: "leak", run: ["node", "-e", "console.error('boom ' + process.env.MY_KEY); process.exit(1)"] }], ["MY_KEY"]);
    const plan = await ops.rebuildPlan({ root: repo.dir });
    const { jobId } = await ops.rebuildStart({ root: repo.dir, digest: plan.digest });
    await ops.whenDone(jobId);
    const job = ops.rebuildJob(jobId);
    expect(job.state).toBe("failed");
    const all = JSON.stringify(job) + JSON.stringify(events) + readFileSync(join(repo.base, "rebuild.log"), "utf8");
    expect(all).not.toContain("secret-value");
  });

  it("refuses an unregistered root on every ops route", async () => {
    const other = makeTempRepo("other");
    try {
      const root = other.dir;
      await expect(ops.cleanupPlan({ root })).rejects.toBeInstanceOf(Error);
      await expect(ops.cleanupApply({ root, token: "t", paths: [] })).rejects.toBeInstanceOf(Error);
      await expect(ops.rebuildPlan({ root })).rejects.toBeInstanceOf(Error);
      await expect(ops.rebuildStart({ root, digest: "d" })).rejects.toBeInstanceOf(Error);
    } finally {
      other.cleanup();
    }
  });
});
