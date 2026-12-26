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
  type S = { uses?: string; run?: string; with?: Record<string, unknown> };
  const all = (parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8")) as { jobs: Record<string, { steps?: S[] }> }).jobs;
  const steps = all["install-bundle"].steps!;

  it("is uploaded by one step only, in install-bundle, with the bundle entry, after the bundle assets", () => {
    const uploads = Object.values(all)
      .flatMap((job) => job.steps ?? [])
      .filter((s) => s.run?.includes(`release upload ${release}`));
    expect(uploads).toHaveLength(1);
    expect(uploads[0].run).toContain("--bundle-dir");
    const assets = steps.findIndex((s) => s.run?.includes(`release upload ${bundles}`));
    expect(assets).toBeGreaterThanOrEqual(0);
    expect(steps.findIndex((s) => s.run?.includes(`release upload ${release}`))).toBeGreaterThan(assets);
  });

  it("uploads the bundle only after the secret scan", () => {
    const scan = steps.findIndex((s) => s.run?.includes("release-guard.mjs"));
    expect(scan).toBeGreaterThanOrEqual(0);
    expect(scan).toBeLessThan(steps.findIndex((s) => s.run?.includes(`release upload ${bundles}`)));
  });

  it("is built from a checkout that fetches the tags the tag job just pushed", () => {
    expect(steps.find((s) => s.uses?.startsWith("actions/checkout"))?.with?.["fetch-tags"]).toBe(true);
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
  type Step = { run?: string };
  const runs = (
    parse(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8")) as { jobs: { release: { steps: Step[] } } }
  ).jobs.release.steps.flatMap((s) => (s.run ? [s.run] : []));

  it("publishes the component's GitHub release with notes and no asset files (machines update from the install bundle)", () => {
    const create = runs.find((r) => r.includes("release create"))!.replace(/\s*\\\n\s*/g, " ");
    expect(create).toMatch(/release create "\$\{\{ steps\.tag\.outputs\.tag \}\}" --title /);
    expect(create, "a rerun keeps an existing release").toMatch(/release view .* \|\| gh release create/);
    expect(create).toContain("--notes-file");
    expect(runs.join("\n")).not.toMatch(/release upload|tar\.gz|\.sha256/);
  });
});
