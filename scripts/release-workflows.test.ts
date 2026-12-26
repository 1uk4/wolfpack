// The release manifest is a pure function of the published releases, so the publishing job must be able to rebuild it on any
// successful run, including one where the tag job found nothing to tag (build skipped). Only a failed or cancelled build blocks it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Job = { if?: string };
const jobs = (file: string) => (parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8")) as { jobs: Record<string, Job> }).jobs;

describe.each(["release-main.yml", "release-stable.yml"])("%s", (file) => {
  const j = jobs(file);

  it("builds only when the tag job produced tags", () => {
    expect(j.build.if).toContain("tags != '[]'");
  });

  it("publishes the manifest even when nothing was tagged (build skipped), but not after a failed build", () => {
    const cond = j["install-bundle"].if ?? "";
    expect(cond).not.toContain("tags != '[]'");
    expect(cond).toContain("needs.tag.result == 'success'");
    expect(cond).toContain("needs.build.result != 'failure'");
    expect(cond).toContain("needs.build.result != 'cancelled'");
  });
});

describe("release-main.yml workflow ref", () => {
  type S = { name?: string; run?: string };
  const tagSteps = (parse(readFileSync(new URL("../.github/workflows/release-main.yml", import.meta.url), "utf8")) as { jobs: { tag: { steps: S[] } } }).jobs
    .tag.steps;

  it("refuses to run when the checked-out ref's workflows differ from the dispatched workflow's (a dispatch without --ref would build with stable's release.yml)", () => {
    const guard = tagSteps.find((s) => s.run?.includes("GITHUB_SHA") && s.run.includes(".github/workflows"));
    expect(guard?.run).toContain("git diff --quiet");
    expect(guard?.run).toContain("--ref");
    expect(tagSteps.indexOf(guard!)).toBeLessThan(tagSteps.findIndex((s) => s.run?.includes("auto-tag.mjs")));
  });
});

describe.each([
  ["release-main.yml", "main-manifest", "install-bundle-main"],
  ["release-stable.yml", "stable-manifest", "install-bundle-stable"],
])("%s manifest", (file, release, bundles) => {
  type S = { run?: string };
  const all = Object.values(
    (parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8")) as { jobs: Record<string, { steps?: S[] }> }).jobs,
  ).flatMap((job) => job.steps ?? []);
  const at = (needle: string) => all.flatMap((s, i) => (s.run?.includes(needle) ? [i] : []));

  it("is uploaded by one step only, with the bundle entry, after the bundle assets", () => {
    const manifest = at(`release upload ${release}`);
    expect(manifest).toHaveLength(1);
    expect(all[manifest[0]].run).toContain("--bundle-dir");
    expect(manifest[0]).toBeGreaterThan(at(`release upload ${bundles}`)[0]);
  });
});

describe("release-main.yml prune", () => {
  type S = { run?: string };
  const steps = (
    parse(readFileSync(new URL("../.github/workflows/release-main.yml", import.meta.url), "utf8")) as { jobs: { "install-bundle": { steps: S[] } } }
  ).jobs["install-bundle"].steps;

  it("runs after main.json is published, because it reads it", () => {
    const publish = steps.findIndex((s) => s.run?.includes("release upload main-manifest"));
    expect(steps.findIndex((s) => s.run?.includes("prune-main-releases.mjs"))).toBeGreaterThan(publish);
  });
});

describe("release.yml", () => {
  type Step = { uses?: string; run?: string };
  const steps = (parse(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8")) as { jobs: { release: { steps: Step[] } } }).jobs
    .release.steps;

  it("sets up pnpm before release-build.sh (the console recipe calls pnpm)", () => {
    const pnpm = steps.findIndex((s) => s.uses?.startsWith("pnpm/action-setup"));
    const build = steps.findIndex((s) => s.run?.includes("release-build.sh"));
    expect(pnpm).toBeGreaterThanOrEqual(0);
    expect(pnpm).toBeLessThan(build);
  });

  it("installs with pnpm (no npm ci) before release-build.sh, for everything but the Docker-built wolfd", () => {
    type S = Step & { if?: string };
    const all = steps as S[];
    const pnpmInstall = all.findIndex((s) => s.run?.includes("pnpm install --frozen-lockfile") && s.if?.includes("!= 'wolfd'"));
    const build = all.findIndex((s) => s.run?.includes("release-build.sh"));
    expect(pnpmInstall).toBeGreaterThanOrEqual(0);
    expect(pnpmInstall).toBeLessThan(build);
    expect(all.some((s) => s.run?.includes("npm ci"))).toBe(false);
  });
});
