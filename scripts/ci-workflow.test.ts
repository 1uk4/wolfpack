// Guards the CI workflows' wiring: ci.yml is the PR gate (default project only), after-merge.yml the slow stream; pnpm everywhere, restore-only setup caches.
// release.yml is deliberately not checked here (releases build with npm; pnpm is for development and CI only).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { id?: string; if?: string; name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Job = {
  steps?: Step[];
  if?: string;
  needs?: string | string[];
  "timeout-minutes"?: number;
  strategy?: { "fail-fast"?: boolean; matrix?: { shard?: string[] } };
};
type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job> };
const load = (f: string) => readFileSync(new URL(`../.github/${f}`, import.meta.url), "utf8");
const raw = load("workflows/ci.yml");
const ci = parse(raw) as Workflow;
const am = parse(load("workflows/after-merge.yml")) as Workflow;
const ACTION = "./.github/actions/setup";
const action = (
  existsSync(new URL("../.github/actions/setup/action.yml", import.meta.url)) ? parse(load("actions/setup/action.yml")) : { runs: { steps: [] } }
) as { runs: { using?: string; steps: Step[] } };
const effective = (j: Job): Step[] => (j.steps ?? []).flatMap((s) => (s.uses === ACTION ? action.runs.steps : [s]));
const runsOf = (w: Workflow) =>
  Object.entries(w.jobs).flatMap(([job, j]) =>
    effective(j)
      .filter((s) => s.run)
      .map((s) => ({ job, step: s.name ?? s.run!.split("\n")[0], run: s.run! })),
  );
const code = (s: string) =>
  s
    .split("\n")
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");
const installers = (w: Workflow) =>
  Object.entries(w.jobs)
    .filter(([, j]) => effective(j).some((s) => s.run && /\bpnpm install\b/.test(s.run)))
    .map(([n]) => n);

describe("ci.yml is the fast PR gate", () => {
  it("runs on pull requests only and has no detect job (each job runs affected.mjs itself)", () => {
    expect(Object.keys(ci.on)).toEqual(["pull_request"]);
    expect(ci.jobs.detect).toBeUndefined();
    for (const n of ["checks", "typecheck", "vitest", "console-tests"]) {
      expect(ci.jobs[n].needs, n).toBeUndefined();
      expect(
        (ci.jobs[n].steps ?? []).some((s) => s.uses === "./.github/actions/affected"),
        n,
      ).toBe(true);
    }
  });

  it("has none of the slow jobs and never runs the slow project, live tests or secrets", () => {
    expect(Object.keys(ci.jobs).sort()).toEqual(["checks", "ci", "console-tests", "install-e2e", "runtime", "stable", "typecheck", "vitest"]);
    expect(code(raw)).not.toMatch(/--project slow|build-runtime|secrets\.|test:live|pull_request_target/);
  });

  it("every vitest invocation selects the default project and a shard", () => {
    const lines = runsOf(ci)
      .filter((r) => r.job === "vitest")
      .flatMap((r) => code(r.run).split("\n"))
      .filter((l) => /\bvitest run\b/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.filter((l) => !/--project default\b/.test(l))).toEqual([]);
    expect(lines.filter((l) => !/--shard "\$SHARD"/.test(l))).toEqual([]);
    expect(ci.jobs.vitest.strategy?.matrix?.shard).toEqual(["1/3", "2/3", "3/3"]);
    expect(ci.jobs.vitest.strategy?.["fail-fast"]).toBe(false);
  });

  it("a PR into stable calls after-merge.yml as the stable job, which the ci aggregate needs", () => {
    const j = ci.jobs.stable as Job & { uses?: string };
    expect(j.uses).toBe("./.github/workflows/after-merge.yml");
    expect(j.if).toBe("github.base_ref == 'stable'");
    expect(am.on).toHaveProperty("workflow_call");
    expect(am.on).not.toHaveProperty("pull_request");
  });

  it("a PR into wolf/1uk4 calls after-merge.yml with scope=runtime; the ci aggregate needs it and the called jobs skip themselves", () => {
    const j = ci.jobs.runtime as Job & { uses?: string; with?: { scope?: string } };
    expect(j.uses).toBe("./.github/workflows/after-merge.yml");
    expect(j.if).toBe("github.base_ref == 'wolf/1uk4'");
    expect(j.with?.scope).toBe("runtime");
    expect([ci.jobs.ci.needs].flat()).toContain("runtime");
    for (const n of ["console-smoke", "release-smoke", "eval"]) expect(am.jobs[n].if, n).toMatch(/inputs\.scope != 'runtime'/);
    for (const n of ["slow", "tracer"])
      expect(JSON.stringify(am.jobs[n].steps?.find((s) => s.uses === "./.github/actions/affected")), n).toContain("inputs.scope");
  });

  it("the ci aggregate always runs, needs every other job and fails on any result other than success or skipped", () => {
    expect(ci.jobs.ci.if).toBe("always()");
    expect([ci.jobs.ci.needs].flat().sort()).toEqual(
      Object.keys(ci.jobs)
        .filter((n) => n !== "ci")
        .sort(),
    );
    expect(runsOf(ci).find((r) => r.job === "ci" && /select\(\. != "success" and \. != "skipped"\)/.test(r.run))).toBeDefined();
  });

  it("typecheck is its own job; checks runs the guards and lint, and its final fail step accounts for them", () => {
    expect(
      runsOf(ci)
        .filter((r) => /tsc --build/.test(r.run))
        .every((r) => r.job !== "checks"),
    ).toBe(true);
    expect(runsOf(ci).some((r) => r.job === "typecheck" && /tsc --build/.test(r.run))).toBe(true);
    const steps = ci.jobs.checks.steps!;
    const lint = steps.find((s) => s.run && /^pnpm lint$/.test(s.run))!;
    const fail = steps.find((s) => s.name === "fail if any check failed")!;
    expect(fail.env?.LINT).toBe(`\${{ steps.${lint.id}.outcome }}`);
    const fmt = steps.find((s) => s.run === "pnpm format:check")!;
    expect(fail.env?.FMT).toBe(`\${{ steps.${fmt.id}.outcome }}`);
    expect(fail.run).toMatch(/\$LINT" != success/);
    expect(fail.run).toMatch(/\$FMT" != success/);
  });

  it("console tests are split over 5 shards", () => {
    expect(ci.jobs["console-tests"].strategy?.matrix?.shard).toEqual(["1/5", "2/5", "3/5", "4/5", "5/5"]);
  });

  it("the console tests run through pnpm --filter", () => {
    const r = runsOf(ci).find((x) => x.step === "console tests");
    expect(r?.job).toBe("console-tests");
    expect(r?.run).toMatch(/pnpm --filter @wolfpack\/console (run )?test/);
  });

  it("no turbo remote cache in CI", () => {
    expect(raw).not.toMatch(/TURBO_(TOKEN|TEAM|REMOTE)|--remote-cache|remote-cache/i);
  });
});

describe("shared setup: pnpm, restore-only caches", () => {
  it("no run step calls npm or npx, in either workflow", () => {
    const bad = [...runsOf(ci), ...runsOf(am)].filter((r) => /(^|[\s;&|(])(npm|npx)\s/.test(code(r.run))).map((r) => `${r.job}: ${r.step}`);
    expect(bad).toEqual([]);
  });

  it("every installing job installs frozen, gets its setup from the one composite action and does not repeat it inline", () => {
    for (const w of [ci, am]) {
      const bad = runsOf(w).filter((r) => /\bpnpm install\b/.test(code(r.run)) && !/pnpm install --frozen-lockfile/.test(r.run));
      expect(bad).toEqual([]);
      expect(installers(w).filter((n) => !(w.jobs[n].steps ?? []).some((s) => s.uses === ACTION))).toEqual([]);
      const inline = Object.entries(w.jobs).filter(([, j]) =>
        (j.steps ?? []).some((s) => /^(pnpm\/action-setup|actions\/cache)/.test(s.uses ?? "") || (s.run && /pnpm install\b/.test(s.run))),
      );
      expect(inline.map(([n]) => n)).toEqual([]);
    }
    expect(installers(ci)).toEqual(expect.arrayContaining(["checks", "typecheck", "vitest", "console-tests"]));
    expect(action.runs.using).toBe("composite");
  });

  it("pnpm is set up before setup-node from the packageManager field, and the pnpm store is not cached", () => {
    const steps = action.runs.steps;
    const setup = steps.findIndex((s) => s.uses?.startsWith("pnpm/action-setup@"));
    const node = steps.findIndex((s) => s.uses?.startsWith("actions/setup-node@"));
    expect(setup).toBeGreaterThanOrEqual(0);
    expect(setup).toBeLessThan(node);
    expect(steps[setup].with?.version).toBeUndefined();
    expect(steps[node].with?.cache).toBeUndefined();
    expect(steps[node].with?.["package-manager-cache"]).toBe(false);
  });

  it("setup only restores caches: the node_modules key has no restore-keys, hashes the lockfile, and install runs only on a miss", () => {
    expect(action.runs.steps.filter((s) => /^actions\/cache(@|\/save)/.test(s.uses ?? ""))).toEqual([]);
    const nm = action.runs.steps.find((s) => s.uses?.startsWith("actions/cache/restore@") && /node_modules/.test(String(s.with?.path)))!;
    expect(nm.with).not.toHaveProperty("restore-keys");
    expect(String(nm.with!.key)).toMatch(/hashFiles\([^)]*'pnpm-lock\.yaml'/);
    expect(String(nm.with!.key)).toContain("runner.os");
    const install = action.runs.steps.find((s) => s.run && /pnpm install --frozen-lockfile/.test(s.run))!;
    expect(install.if).toBe(`steps.${nm.id}.outputs.cache-hit != 'true'`);
  });

  it("caches are saved only on a push to the home branch or stable, by the after-merge workflow", () => {
    const save = parse(load("actions/save-caches/action.yml")) as { runs: { steps: Step[] } };
    expect(save.runs.steps.length).toBe(2);
    for (const s of save.runs.steps) {
      expect(s.uses).toMatch(/^actions\/cache\/save@/);
      expect(s.if).toMatch(/github\.event_name == 'push' && \(github\.ref == 'refs\/heads\/[\w\/-]+' \|\| github\.ref == 'refs\/heads\/stable'\)/);
    }
    expect(raw).not.toMatch(/save-caches/);
    expect(Object.values(am.jobs).some((j) => (j.steps ?? []).some((s) => s.uses === "./.github/actions/save-caches"))).toBe(true);
  });

  it("tsc --build is never gated on a cache hit (it is the check)", () => {
    expect(action.runs.steps.some((s) => s.uses?.startsWith("actions/cache/restore@") && /dist/.test(String(s.with?.path)))).toBe(true);
    for (const w of [ci, am])
      for (const j of Object.values(w.jobs))
        for (const s of j.steps ?? []) {
          if (s.run && /exec tsc --build/.test(s.run)) expect(s.if ?? "").not.toMatch(/cache-hit/);
        }
  });
});

describe("after-merge.yml is the slow stream", () => {
  it("triggers: push to wolf/1uk4 and stable, workflow_call (PR into stable), nightly, manual", () => {
    const on = am.on as { push: { branches: string[] }; schedule: { cron: string }[] };
    expect(on.push.branches).toEqual(["wolf/1uk4", "stable"]);
    expect(on.schedule[0].cron).toBe("0 3 * * *");
    expect(am.on).toHaveProperty("workflow_dispatch");
  });

  it("the slow job selects the slow project with a shard and builds the desktop runtime bundles", () => {
    const lines = runsOf(am)
      .filter((r) => r.job === "slow")
      .flatMap((r) => code(r.run).split("\n"))
      .filter((l) => /\bvitest run\b/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.filter((l) => !/--project slow\b/.test(l) || !/--shard "\$SHARD"/.test(l))).toEqual([]);
    expect(runsOf(am).some((r) => r.job === "slow" && /build-runtime\.mjs/.test(r.run))).toBe(true);
    expect(am.jobs.slow.strategy?.matrix?.shard).toEqual(["1/3", "2/3", "3/3"]);
  });

  it("tracer, console-smoke and release-smoke run affected.mjs and gate every run step on their flag", () => {
    for (const [n, flag] of [
      ["tracer", "TRACER"],
      ["console-smoke", "CONSOLE"],
      ["release-smoke", "RELEASE_SMOKE"],
    ]) {
      const steps = am.jobs[n].steps!;
      expect(
        steps.some((s) => s.uses === "./.github/actions/affected"),
        n,
      ).toBe(true);
      expect(
        steps.filter((s) => s.run).every((s) => (s.if ?? "").includes(`env.${flag} == 'true'`) || s.if === "failure()"),
        n,
      ).toBe(true);
    }
  });

  it("the eval job runs pnpm test:eval after a frozen install and the kb build, only on full runs, in its own non-cancelling group", () => {
    const job = am.jobs.eval as Job & { concurrency?: { "cancel-in-progress"?: boolean } };
    expect(job.if).toContain("github.base_ref == 'stable'");
    expect(job.if).toContain("github.event_name == 'schedule'");
    const steps = effective(job);
    const install = steps.findIndex((s) => s.run && /pnpm install --frozen-lockfile/.test(s.run));
    const build = steps.findIndex((s) => s.run && /tsc --build packages\/kb\b/.test(s.run));
    const evalRun = steps.findIndex((s) => s.run && /^pnpm test:eval$/m.test(s.run));
    expect(install).toBeGreaterThanOrEqual(0);
    expect(build).toBeGreaterThan(install);
    expect(evalRun).toBeGreaterThan(build);
    expect(job.concurrency?.["cancel-in-progress"]).toBe(false);
  });

  it("full runs (stable, nightly, manual) pass an empty base to affected.mjs", () => {
    const a = load("actions/affected/action.yml");
    expect(a).toContain('"$BASE_REF" = stable');
    expect(a).toContain("refs/heads/stable");
    expect(a).toContain("= schedule");
    expect(a).toMatch(/if \[ "\$FULL" = true \]; then BASE=""/);
  });

  it("the report job reports one ci-after-merge issue (open or comment on failure, close when green) and never runs on PRs", () => {
    const r = am.jobs.report;
    expect(r.if).toBe("always() && github.event_name != 'pull_request'");
    expect([r.needs].flat().sort()).toEqual(
      Object.keys(am.jobs)
        .filter((n) => n !== "report")
        .sort(),
    );
    const run = r.steps![0].run!;
    expect(run).toMatch(/issue create --label ci-after-merge/);
    expect(run).toMatch(/issue comment/);
    expect(run).toMatch(/issue close/);
  });
});

describe("time budgets", () => {
  it("every job's timeout-minutes equals .github/ci-budgets.json for its workflow (and no job is missing)", () => {
    const budgets = JSON.parse(load("ci-budgets.json")) as Record<string, Record<string, number>>;
    const actual = (w: Workflow) => Object.fromEntries(Object.entries(w.jobs).map(([n, j]) => [n, j["timeout-minutes"]]));
    expect(actual(ci)).toEqual(budgets.ci);
    expect(actual(am)).toEqual(budgets["after-merge"]);
  });
});

// Fork PRs run untrusted code on our CI, so the workflows must not hand it secrets, write tokens, or a self-hosted machine.
// wolfpack-test: no-cache
describe("workflows are safe for public fork PRs", () => {
  const dir = new URL("../.github/", import.meta.url);
  const wfs = readdirSync(new URL("workflows/", dir))
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => `workflows/${f}`);
  const acts = readdirSync(new URL("actions/", dir))
    .flatMap((d) => [`actions/${d}/action.yml`, `actions/${d}/action.yaml`])
    .filter((f) => existsSync(new URL(f, dir)));
  const usesOf = (f: string) => [...code(load(f)).matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
  const labels = (r: unknown): string[] =>
    typeof r === "string" ? [r] : Array.isArray(r) ? r.map(String) : r && typeof r === "object" ? labels((r as { labels?: unknown }).labels) : [];

  it("pins every third-party action to a full commit SHA (a moved tag cannot swap in new code)", () => {
    expect(wfs.length).toBeGreaterThan(0);
    expect(acts.length).toBeGreaterThan(0);
    const loose = [...wfs, ...acts].flatMap((f) =>
      usesOf(f)
        .filter((u) => !u.startsWith("./") && !/@[0-9a-f]{40}$/.test(u))
        .map((u) => `${f}: ${u}`),
    );
    expect(loose).toEqual([]);
  });

  it("never triggers on pull_request_target (it runs with secrets and a write token)", () => {
    for (const f of wfs) {
      const on = (parse(load(f)) as { on?: unknown }).on;
      const events = typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {});
      expect(events, f).not.toContain("pull_request_target");
    }
  });

  it("never runs a job on a self-hosted runner", () => {
    const selfHosted = wfs.flatMap((f) =>
      Object.entries((parse(load(f)) as { jobs?: Record<string, { "runs-on"?: unknown }> }).jobs ?? {})
        .filter(([, j]) => labels(j["runs-on"]).includes("self-hosted"))
        .map(([n]) => `${f}: ${n}`),
    );
    expect(selfHosted).toEqual([]);
  });

  it("sets top-level permissions in every workflow", () => {
    for (const f of wfs) expect(parse(load(f)) as { permissions?: unknown }, f).toHaveProperty("permissions");
  });
});
