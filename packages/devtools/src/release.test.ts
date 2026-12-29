import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs, no types
import { computeAffected } from "../../../scripts/affected.mjs";
import {
  bumpVersion,
  compareSemver,
  formatPlan,
  lastTag,
  parseTag,
  parseVersion,
  planRelease,
  dispatchTagBuilds,
  pushTagsAtomically,
  type ReleaseDeps,
} from "./release.js";

const COMPONENTS = ["wolfd", "workerd", "hubd"];
function deps(tags: string[], affected: Record<string, string[]>): ReleaseDeps {
  return {
    tags: () => tags,
    changedFiles: (base) => [base ?? ""],
    affected: (files) => affected[files?.[0] ?? ""] ?? [],
    commits: (base) => [`abc123 change since ${base ?? "start"}`],
  };
}

describe("tag discovery", () => {
  it("parses only <component>/vX.Y.Z", () => {
    expect(parseTag("wolfd/v1.2.3")?.version).toEqual({ major: 1, minor: 2, patch: 3 });
    for (const t of ["v1.2.3", "wolfd/1.2.3", "wolfd/v1.2", "wolfd/v1.2.3-rc1", "stable"]) expect(parseTag(t)).toBeNull();
  });
  it("picks the highest by semver, not string order, and ignores other components", () => {
    const tags = ["wolfd/v0.9.0", "wolfd/v0.10.0", "wolfd/v0.2.0", "hubd/v5.0.0", "wolfdx/v9.0.0"];
    expect(lastTag("wolfd", tags)).toBe("wolfd/v0.10.0");
    expect(lastTag("hubd", tags)).toBe("hubd/v5.0.0");
    expect(lastTag("workerd", tags)).toBeUndefined();
  });
});

describe("bump", () => {
  it("patch/minor/major", () => {
    const v = parseVersion("1.2.3");
    expect(bumpVersion(v, "patch")).toEqual({ major: 1, minor: 2, patch: 4 });
    expect(bumpVersion(v, "minor")).toEqual({ major: 1, minor: 3, patch: 0 });
    expect(bumpVersion(v, "major")).toEqual({ major: 2, minor: 0, patch: 0 });
  });
});

describe("planRelease", () => {
  it("a component with no tag counts as changed: v0.1.0", () => {
    const plan = planRelease({ components: COMPONENTS }, deps([], {}));
    expect(plan.map((p) => p.tag)).toEqual(["wolfd/v0.1.0", "workerd/v0.1.0", "hubd/v0.1.0"]);
    expect(plan.every((p) => p.first && p.previousTag === null)).toBe(true);
  });
  it("selects only components affected since their own last tag, suggests patch", () => {
    const tags = ["wolfd/v0.1.0", "workerd/v0.3.1", "hubd/v1.0.0"];
    const plan = planRelease({ components: COMPONENTS }, deps(tags, { "workerd/v0.3.1": ["workerd"], "hubd/v1.0.0": [], "wolfd/v0.1.0": ["wolfd", "hubd"] }));
    expect(plan.map((p) => [p.tag, p.previousTag])).toEqual([
      ["wolfd/v0.1.1", "wolfd/v0.1.0"],
      ["workerd/v0.3.2", "workerd/v0.3.1"],
    ]);
  });
  it("honours --minor/--major and explicit version, restricted by name", () => {
    const tags = ["wolfd/v0.1.0", "hubd/v1.0.0"];
    const d = deps(tags, { "wolfd/v0.1.0": ["wolfd"], "hubd/v1.0.0": ["hubd"] });
    expect(planRelease({ components: COMPONENTS, only: ["wolfd"], bump: "minor" }, d).map((p) => p.tag)).toEqual(["wolfd/v0.2.0"]);
    expect(planRelease({ components: COMPONENTS, only: ["hubd"], bump: "major" }, d).map((p) => p.tag)).toEqual(["hubd/v2.0.0"]);
    expect(planRelease({ components: COMPONENTS, only: ["wolfd"], version: "2.0.0" }, d).map((p) => p.tag)).toEqual(["wolfd/v2.0.0"]);
  });
  it("rejects unknown components, non-increasing versions and existing tags", () => {
    const d = deps(["wolfd/v0.5.0"], { "wolfd/v0.5.0": ["wolfd"] });
    expect(() => planRelease({ components: COMPONENTS, only: ["nope"] }, d)).toThrow(/unknown component/);
    expect(() => planRelease({ components: COMPONENTS, only: ["wolfd"], version: "0.4.0" }, d)).toThrow(/not above/);
    expect(() => planRelease({ components: ["wolfd"], version: "0.1.0" }, deps(["wolfd/v0.1.0"], { "wolfd/v0.1.0": ["wolfd"] }))).toThrow(/not above/);
  });
  it("reports nothing when nothing changed", () => {
    const plan = planRelease({ components: ["wolfd"] }, deps(["wolfd/v0.1.0"], {}));
    expect(plan).toEqual([]);
    expect(formatPlan(plan)).toMatch(/Nothing to release/);
  });
  it("formats first releases and updates with commits", () => {
    const out = formatPlan(planRelease({ components: ["wolfd"] }, deps([], {})));
    expect(out).toContain("no tag yet -> wolfd/v0.1.0");
    expect(out).toContain("abc123 change since start");
  });
});

describe("auto-tag on stable (patch plan)", () => {
  it("gives changed components +1 patch, skips unchanged ones", () => {
    const tags = ["wolfd/v0.1.4", "workerd/v0.2.0", "hubd/v1.0.9"];
    const plan = planRelease({ components: COMPONENTS, bump: "patch" }, deps(tags, { "wolfd/v0.1.4": ["wolfd"], "hubd/v1.0.9": ["hubd"] }));
    expect(plan.map((i) => i.tag)).toEqual(["wolfd/v0.1.5", "hubd/v1.0.10"]);
  });
  it("skips a component that already has a tag on the commit being tagged (rerun)", () => {
    const tags = ["wolfd/v0.1.4", "wolfd/v0.1.5"];
    const d = { ...deps(tags, { "wolfd/v0.1.4": ["wolfd"], "wolfd/v0.1.5": ["wolfd"] }), headTags: () => ["wolfd/v0.1.5"] };
    const skipped: string[] = [];
    expect(planRelease({ components: ["wolfd"] }, { ...d, onSkip: (c, t) => skipped.push(`${c}: already tagged ${t} at HEAD`) })).toEqual([]);
    expect(skipped).toEqual(["wolfd: already tagged wolfd/v0.1.5 at HEAD"]);
  });
});

describe("releaseVersion (one tag set)", () => {
  const four = ["wolfd", "workerd", "hubd", "console"];
  const old = ["wolfd/v0.1.24", "workerd/v0.1.16", "hubd/v0.1.24", "console/v0.1.27"];
  it("first merge tags every component at releaseVersion, changed or not", () => {
    const plan = planRelease({ components: four, releaseVersion: "0.9.0" }, deps(old, { "wolfd/v0.1.24": ["wolfd"] }));
    expect(plan.map((i) => i.tag)).toEqual(["wolfd/v0.9.0", "workerd/v0.9.0", "hubd/v0.9.0", "console/v0.9.0"]);
  });
  it("after that, only changed components get a patch bump", () => {
    const tags = [...old, "wolfd/v0.9.0", "workerd/v0.9.0", "hubd/v0.9.0", "console/v0.9.0"];
    const plan = planRelease({ components: four, releaseVersion: "0.9.0" }, deps(tags, { "hubd/v0.9.0": ["hubd"] }));
    expect(plan.map((i) => i.tag)).toEqual(["hubd/v0.9.1"]);
  });
  it("fails loudly when releaseVersion is not above a component's last tag", () => {
    expect(() => planRelease({ components: four, releaseVersion: "0.1.20" }, deps(old, {}))).toThrow(/releaseVersion 0.1.20 is not above wolfd\/v0.1.24/);
  });
});

describe("releaseVersion on the main channel", () => {
  const four = ["wolfd", "workerd", "hubd", "console"];
  const old = ["wolfd/v0.1.24", "workerd/v0.1.16", "hubd/v0.1.24", "console/v0.1.27", "wolfd/v0.1.25-main.3"];
  const run = (tags: string[], channel: "main" | "stable", changed: Record<string, string[]> = {}) =>
    planRelease({ components: four, channel, releaseVersion: "0.9.0" }, deps(tags, changed)).map((i) => i.tag);
  it("fails loudly when releaseVersion is not above a component's last stable tag", () => {
    expect(() => planRelease({ components: four, channel: "main", releaseVersion: "0.1.20" }, deps(old, {}))).toThrow(
      /releaseVersion 0.1.20 is not above wolfd\/v0.1.24/,
    );
  });
  it("first publish is -main.1 for all four, then -main.2, then stable 0.9.0", () => {
    const first = run(old, "main");
    expect(first).toEqual(["wolfd/v0.9.0-main.1", "workerd/v0.9.0-main.1", "hubd/v0.9.0-main.1", "console/v0.9.0-main.1"]);
    const t2 = [...old, ...first];
    expect(run(t2, "main", { "hubd/v0.9.0-main.1": ["hubd"] })).toEqual(["hubd/v0.9.0-main.2"]);
    expect(run(t2, "stable", { "wolfd/v0.1.24": ["wolfd"] })).toContain("hubd/v0.9.0");
    expect(compareSemver(parseTag("x/v0.9.0-main.2")!.version, parseVersion("0.1.25")) > 0).toBe(true);
    expect(compareSemver(parseTag("x/v0.9.0-main.2")!.version, parseVersion("0.9.0")) < 0).toBe(true);
  });
});

describe("main channel tags", () => {
  const plan = (tags: string[], channel: "stable" | "main") =>
    planRelease({ components: ["wolfd"], channel }, deps(tags, Object.fromEntries(tags.map((t) => [t, ["wolfd"]])))).map((i) => i.tag);
  it("parses -main.N tags and orders them below their release", () => {
    expect(parseTag("wolfd/v0.1.5-main.2")?.version).toEqual({ major: 0, minor: 1, patch: 5, main: 2 });
    expect(lastTag("wolfd", ["wolfd/v0.1.5", "wolfd/v0.1.5-main.2", "wolfd/v0.1.4-main.9"])).toBe("wolfd/v0.1.5");
    expect(lastTag("wolfd", ["wolfd/v0.1.4", "wolfd/v0.1.5-main.10", "wolfd/v0.1.5-main.9"])).toBe("wolfd/v0.1.5-main.10");
    expect(lastTag("wolfd", ["wolfd/v0.1.4", "wolfd/v0.1.5-main.1"], true)).toBe("wolfd/v0.1.4");
  });
  it("main starts a new core at .1 after a stable tag, then counts up on the same core", () => {
    expect(plan(["wolfd/v0.1.4"], "main")).toEqual(["wolfd/v0.1.5-main.1"]);
    expect(plan(["wolfd/v0.1.4", "wolfd/v0.1.5-main.1", "wolfd/v0.1.5-main.2"], "main")).toEqual(["wolfd/v0.1.5-main.3"]);
    expect(plan([], "main")).toEqual(["wolfd/v0.1.0-main.1"]);
  });
  it("main moves to the next core once stable shipped the one it was pre-releasing", () => {
    expect(plan(["wolfd/v0.1.4", "wolfd/v0.1.5-main.2", "wolfd/v0.1.5"], "main")).toEqual(["wolfd/v0.1.6-main.1"]);
  });
  it("stable takes the core main pre-released, else bumps a patch", () => {
    expect(plan(["wolfd/v0.1.4", "wolfd/v0.1.5-main.1", "wolfd/v0.1.5-main.2"], "stable")).toEqual(["wolfd/v0.1.5"]);
    expect(plan(["wolfd/v0.1.4"], "stable")).toEqual(["wolfd/v0.1.5"]);
    expect(plan(["wolfd/v0.1.5", "wolfd/v0.1.5-main.2"], "stable")).toEqual(["wolfd/v0.1.6"]);
  });
});

describe("release filter: only files a component ships make a tag", () => {
  const ws = (name: string, dir: string, deps: string[] = []) => ({ name, dir, deps, inTsRoot: true, hasTest: true, distImports: [] });
  const workspaces = [
    ws("@wolfpack/protocol", "packages/protocol"),
    ws("@wolfpack/agents", "packages/agents"),
    ws("@wolfpack/wolfd", "packages/wolfd", ["@wolfpack/protocol", "@wolfpack/agents"]),
    ws("@wolfpack/hubd", "packages/hubd"),
    ws("@wolfpack/workerd", "packages/workerd"),
    ws("@wolfpack/console", "packages/console"),
    ws("@wolfpack/cli", "packages/cli", ["@wolfpack/wolfd"]),
  ];
  const all = ["wolfd", "workerd", "hubd", "console"];
  const tagsFor = (changed: string[]) =>
    planRelease(
      { components: all },
      {
        tags: () => all.map((c) => `${c}/v0.1.0`),
        changedFiles: () => changed,
        affected: (files) => computeAffected(files, workspaces).components,
        commits: () => [],
      },
    ).map((i) => i.component);

  it("PR #15 (workflows, auto-tag, cli) tags nothing", () => {
    expect(
      tagsFor([
        ".github/workflows/release-stable.yml",
        ".github/workflows/release.yml",
        "packages/cli/src/commands/release.ts",
        "packages/cli/src/release.test.ts",
        "packages/cli/src/release.ts",
        "packages/cli/src/pr-prepare.ts",
        "packages/cli/src/pr-prepare.test.ts",
        "scripts/auto-tag.mjs",
      ]),
    ).toEqual([]);
  });
  it("test-only and CI-only changes tag nothing", () => {
    expect(
      tagsFor(["packages/hubd/src/store.test.ts", "packages/hubd/tests/a.ts", "vitest.config.ts", "turbo.json", "scripts/affected.mjs", "docs/x.md"]),
    ).toEqual([]);
  });
  it("lint, format and unused-code settings make CI rerun everything but tag nothing", () => {
    for (const f of [".oxlintrc.json", ".oxfmtrc.json", "knip.jsonc"]) expect(tagsFor([f]), f).toEqual([]);
  });
  it("source of a workspace dep tags its dependents", () => {
    expect(tagsFor(["packages/protocol/src/a.ts"])).toEqual(["wolfd"]);
  });
  it("shipped Markdown (agent prompts, standards) tags its dependents; plain docs and READMEs tag nothing", () => {
    expect(tagsFor(["packages/agents/agents/x.md"])).toEqual(["wolfd"]);
    expect(tagsFor(["packages/agents/standards/testing.md"])).toEqual(["wolfd"]);
    expect(tagsFor(["packages/agents/prompts/new-work.md"])).toEqual(["wolfd"]);
    expect(tagsFor(["README.md", "docs/x.md", "packages/client/README.md", "packages/agents/README.md"])).toEqual([]);
  });
  it("a deploy/<component>/ file tags only that component", () => {
    expect(tagsFor(["deploy/hubd/setup.sh"])).toEqual(["hubd"]);
    expect(tagsFor(["deploy/console/RUNBOOK.md"])).toEqual(["console"]);
    expect(tagsFor(["deploy/unknown/x"])).toEqual([]);
  });
  it("lockfile, root package.json or a release recipe tag everything", () => {
    for (const f of ["pnpm-lock.yaml", "package.json", "scripts/release-notes.sh", "scripts/release-components.json", "deploy/release/Dockerfile"])
      expect(tagsFor([f]).sort()).toEqual([...all].sort());
  });
});

describe("dispatching builds after a manual push", () => {
  const four = ["wolfd/v0.1.5", "hubd/v1.0.10", "console/v0.2.1", "workerd/v0.3.1"];
  it("dispatches release.yml once per tag, in order, when more than 3 tags were pushed", () => {
    const calls: string[][] = [];
    const r = dispatchTagBuilds((...a) => void calls.push(a), four);
    expect(calls).toEqual(four.map((t) => ["workflow", "run", "release.yml", "-f", `tag=${t}`]));
    expect(r.failed).toEqual([]);
    expect(r.dispatched).toEqual(four);
  });
  it("dispatches nothing for 3 tags, the tag trigger builds those", () => {
    const calls: string[][] = [];
    const r = dispatchTagBuilds((...a) => void calls.push(a), four.slice(0, 3));
    expect(calls).toEqual([]);
    expect(r.dispatched).toEqual([]);
  });
  it("on a dispatch failure keeps going and returns every undispatched tag with its gh command", () => {
    const run = (...a: string[]) => {
      if (a[4] === "tag=hubd/v1.0.10") throw new Error("gh: not found");
    };
    const r = dispatchTagBuilds(run, four);
    expect(r.dispatched).toEqual(["wolfd/v0.1.5", "console/v0.2.1", "workerd/v0.3.1"]);
    expect(r.failed).toEqual(["hubd/v1.0.10"]);
    expect(r.commands).toEqual(["gh workflow run release.yml -f tag=hubd/v1.0.10"]);
  });
});

describe("pushing tags", () => {
  const four = ["wolfd/v0.1.5", "hubd/v1.0.10", "console/v0.2.1", "workerd/v0.3.1"];
  it("pushes every tag in one atomic git push, never a branch", () => {
    const calls: string[][] = [];
    pushTagsAtomically((...args) => void calls.push(args), "origin", four);
    expect(calls).toEqual([["push", "--atomic", "origin", ...four.map((t) => `refs/tags/${t}`)]]);
  });
  it("on rejection deletes the local tags it was given and throws naming the rejected ref", () => {
    const calls: string[][] = [];
    const git = (...args: string[]) => {
      calls.push(args);
      if (args[0] === "push")
        throw Object.assign(new Error("Command failed: git push"), {
          stderr: " ! [remote rejected] workerd/v0.3.1 -> workerd/v0.3.1 (deny)\nerror: failed to push some refs",
        });
    };
    expect(() => pushTagsAtomically(git, "origin", four)).toThrow(/workerd\/v0\.3\.1/);
    expect(calls.slice(1)).toEqual(four.map((t) => ["tag", "-d", t]));
  });
});

describe("retiredVersions ignores the retired 0.9.0-main line", () => {
  const four = ["wolfd", "workerd", "hubd", "console"];
  const old = ["wolfd/v0.1.24", "workerd/v0.1.16", "hubd/v0.1.24", "console/v0.1.27", ...four.flatMap((c) => [`${c}/v0.9.0-main.1`, `${c}/v0.9.0-main.7`])];
  const run = (tags: string[], channel: "main" | "stable", changed: Record<string, string[]> = {}) =>
    planRelease({ components: four, channel, releaseVersion: "0.2.0", retiredVersions: ["0.9.0"] }, deps(tags, changed)).map((i) => i.tag);
  const withStable = (v: string) => (tags: string[]) => [...tags, ...four.map((c) => `${c}/v${v}`)];
  it("main starts at 0.2.0-main.1 although 0.9.0-main.N tags exist", () => {
    expect(run(old, "main")).toEqual(four.map((c) => `${c}/v0.2.0-main.1`));
  });
  it("stable tags 0.2.0, then 0.2.1, then 0.2.2 (later releases are not dropped)", () => {
    expect(run(old, "stable")).toEqual(four.map((c) => `${c}/v0.2.0`));
    const t0 = withStable("0.2.0")(old);
    expect(run(t0, "stable", { "hubd/v0.2.0": ["hubd"] })).toEqual(["hubd/v0.2.1"]);
    const t1 = [...t0, "hubd/v0.2.1"];
    expect(run(t1, "stable", { "hubd/v0.2.1": ["hubd"] })).toEqual(["hubd/v0.2.2"]);
  });
  it("main after stable 0.2.1 continues from it and never uses a 0.9.0 base", () => {
    const tags = [...withStable("0.2.0")(old), "hubd/v0.2.1"];
    const out = run(tags, "main", { "hubd/v0.2.1": ["hubd"], "wolfd/v0.2.0": ["wolfd"] });
    expect(out).toEqual(["wolfd/v0.2.1-main.1", "hubd/v0.2.2-main.1"]);
  });
});
