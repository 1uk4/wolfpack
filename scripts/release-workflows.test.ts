// The release manifest is a pure function of the published releases, so the manifest job must be able to rebuild it on any
// successful run, including one where the tag job found nothing to tag (build skipped). Only a failed or cancelled build blocks it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Job = { if?: string };
const jobs = (file: string) => (parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8")) as { jobs: Record<string, Job> }).jobs;

describe.each([
  ["release-main.yml", "install-bundle"],
  ["release-stable.yml", "manifest"],
])("%s", (file, publisher) => {
  const j = jobs(file);

  it("builds only when the tag job produced tags", () => {
    expect(j.build.if).toContain("tags != '[]'");
  });

  it("rebuilds the manifest even when nothing was tagged (build skipped), but not after a failed build", () => {
    const cond = j[publisher].if ?? "";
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

describe("release-main.yml main.json", () => {
  type S = { run?: string };
  const all = Object.values(
    (parse(readFileSync(new URL("../.github/workflows/release-main.yml", import.meta.url), "utf8")) as { jobs: Record<string, { steps?: S[] }> }).jobs,
  ).flatMap((job) => job.steps ?? []);
  const at = (re: RegExp) => all.flatMap((s, i) => (re.test(s.run ?? "") ? [i] : []));

  it("is uploaded by one step only, with the bundle entry, after the bundle assets and before the prune that reads it", () => {
    const manifest = at(/release upload main-manifest/);
    expect(manifest).toHaveLength(1);
    expect(all[manifest[0]].run).toContain("--bundle-dir");
    expect(manifest[0]).toBeGreaterThan(at(/release upload install-bundle-main/)[0]);
    expect(at(/prune-main-releases\.mjs/)[0]).toBeGreaterThan(manifest[0]);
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
