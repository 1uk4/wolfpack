/**
 * Release planning for `wolfpack release`: per component, find its last `<component>/vX.Y.Z` tag, ask
 * scripts/affected.mjs (computeAffected) whether it changed since then, and suggest the next version.
 * Pure helpers here (unit-tested); git/affected access is injected via ReleaseDeps.
 */

export type Bump = "patch" | "minor" | "major";

export interface Semver {
  major: number;
  minor: number;
  patch: number;
  /** N of a `-main.N` prerelease (the main channel); absent on a stable release. */
  main?: number;
}

type Channel = "stable" | "main";

const TAG_RE = /^([a-z0-9]+)\/v(\d+)\.(\d+)\.(\d+)(?:-main\.([1-9]\d*))?$/;

export function parseTag(tag: string): { component: string; version: Semver } | null {
  const m = TAG_RE.exec(tag);
  if (!m) return null;
  const version: Semver = { major: +m[2]!, minor: +m[3]!, patch: +m[4]! };
  if (m[5]) version.main = +m[5];
  return { component: m[1]!, version };
}

function formatVersion(v: Semver): string {
  return `${v.major}.${v.minor}.${v.patch}${v.main ? `-main.${v.main}` : ""}`;
}

export function parseVersion(s: string): Semver {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (!m) throw new Error(`version must be X.Y.Z, got "${s}"`);
  return { major: +m[1]!, minor: +m[2]!, patch: +m[3]! };
}

/** Semver order; `X.Y.Z-main.N` ranks below `X.Y.Z` and above any lower core. */
export function compareSemver(a: Semver, b: Semver): number {
  const core = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (core) return core;
  if (a.main === undefined || b.main === undefined) return (b.main === undefined ? 0 : 1) - (a.main === undefined ? 0 : 1);
  return a.main - b.main;
}

/** Highest `<component>/vX.Y.Z[-main.N]` tag among `tags`, by semver order; undefined if none. `stableOnly` ignores main prereleases. */
export function lastTag(component: string, tags: string[], stableOnly = false): string | undefined {
  let best: { tag: string; v: Semver } | undefined;
  for (const tag of tags) {
    const p = parseTag(tag);
    if (!p || p.component !== component || (stableOnly && p.version.main !== undefined)) continue;
    if (!best || compareSemver(p.version, best.v) > 0) best = { tag, v: p.version };
  }
  return best?.tag;
}

export function bumpVersion(v: Semver, bump: Bump): Semver {
  if (bump === "major") return { major: v.major + 1, minor: 0, patch: 0 };
  if (bump === "minor") return { major: v.major, minor: v.minor + 1, patch: 0 };
  return { major: v.major, minor: v.minor, patch: v.patch + 1 };
}

const FIRST_VERSION: Semver = { major: 0, minor: 1, patch: 0 };

export interface ReleaseDeps {
  /** All tags in the repo. */
  tags(): string[];
  /** Files changed in <base>..HEAD (changedFiles from scripts/affected.mjs); null = unknown, which marks everything. */
  changedFiles(base: string | null): string[] | null;
  /** Components affected by these files (computeAffected(files, ...).components). */
  affected(files: string[] | null): string[];
  /** One-line commits in <base>..HEAD (all history when base is null). */
  commits(base: string | null): string[];
  /** Tags that point at the commit being released (HEAD). A component with one is already released there. */
  headTags?(): string[];
  /** Called when a component is skipped because it already has a tag at HEAD, so the skip is visible. */
  onSkip?(component: string, tag: string): void;
}

export interface ReleaseOptions {
  components: string[]; // all releasable components
  only?: string[]; // restrict to these
  bump?: Bump;
  version?: string; // explicit X.Y.Z core, applies to every selected component
  /** stable (default): tag X.Y.Z, taking the core a main prerelease already used. main: tag X.Y.Z-main.N. */
  channel?: Channel;
  /**
   * (On main, releaseVersion above the last stable tag is the base: first publish gives X.Y.Z-main.1 for every component.)
   * Stable (release-components.json `releaseVersion`): a component with no `<component>/v<releaseVersion>` tag yet is tagged at
   * this version, changed or not, so one release gives one tag set. Throws when it is not above the component's last stable tag.
   * Once a component has that tag, normal bumping resumes.
   */
  releaseVersion?: string;
  /** Core versions (X.Y.Z) whose tags, either channel, are ignored: a retired line. */
  retiredVersions?: string[];
}

export interface ReleaseItem {
  component: string;
  previousTag: string | null;
  version: string;
  tag: string;
  commits: string[];
  first: boolean;
}

/**
 * Files that cannot change a shipped artifact: CI config and scripts, tests, test/turbo config, the CLI and auto-tagger
 * (no component bundles them: nothing depends on @wolfpack/cli and the release build stages only the wolfd closure).
 * Docs need no rule here: computeAffected already ignores them. Lockfiles, root package.json/tsconfig, workspace config,
 * build/release recipes (scripts/release-*, scripts/build-*, deploy/release/**) mark everything.
 * CI keeps using the unfiltered computeAffected.
 */
const NOT_SHIPPED = [
  /^\.github\//,
  /^scripts\/(auto-tag|affected)\./,
  /^packages\/cli\//,
  /\.(test|spec)\.[^/]+$/,
  /(^|\/)(tests|__tests__)\//,
  /^vitest\.[^/]+$/,
  /^turbo\.json$/,
  /^\.ox(lint|fmt)rc\.json$/,
  /^knip\.jsonc$/,
];

/** Build and release recipes: computeAffected ignores them, but a change can alter every artifact. */
const REBUILDS_ALL = [/^scripts\/(release|build)-[^/]*$/, /^deploy\/release\//];

/**
 * Non-code runtime assets a package ships (read relative to dist; deploy/release/Dockerfile copies package.json "files").
 * computeAffected ignores *.md, so each is reported as a change to its package's package.json: the package and its
 * dependents tag. Only @wolfpack/agents lists such dirs.
 */
const SHIPPED_ASSETS = /^(packages\/agents)\/(agents|standards|prompts)\/.*/;

/** Files to feed computeAffected for a release; null (everything) when a build recipe changed. */
function releaseFiles(changed: string[] | null): string[] | null {
  if (!changed || changed.some((f) => REBUILDS_ALL.some((r) => r.test(f)))) return null;
  return changed.filter((f) => !NOT_SHIPPED.some((r) => r.test(f))).map((f) => f.replace(SHIPPED_ASSETS, "$1/package.json"));
}

/**
 * Drops tags whose core X.Y.Z is in `retired` (release-components.json `retiredVersions`: the pre-launch 0.9.0-main line). The tags
 * stay in git; they are never a previous tag, never a base. An explicit --version does not change this.
 */
function dropRetired(tags: string[], retired: string[] | undefined): string[] {
  if (!retired?.length) return tags;
  const set = new Set(retired.map((r) => formatVersion(parseVersion(r))));
  return tags.filter((t) => {
    const p = parseTag(t);
    return !p || !set.has(formatVersion({ ...p.version, main: undefined }));
  });
}

/** Changed components with their commits and the suggested next tag. Unchanged components are omitted. */
export function planRelease(opts: ReleaseOptions, deps: ReleaseDeps): ReleaseItem[] {
  const tags = dropRetired(deps.tags(), opts.retiredVersions);
  const explicit = opts.version ? parseVersion(opts.version) : undefined;
  for (const o of opts.only ?? []) if (!opts.components.includes(o)) throw new Error(`unknown component "${o}" (releasable: ${opts.components.join(", ")})`);
  const headTags = deps.headTags?.() ?? [];
  const items: ReleaseItem[] = [];
  for (const component of opts.components) {
    if (opts.only?.length && !opts.only.includes(component)) continue;
    const atHead = headTags.find((t) => parseTag(t)?.component === component);
    if (atHead) {
      deps.onSkip?.(component, atHead);
      continue;
    }
    const main = opts.channel === "main";
    const prev = lastTag(component, tags, !main) ?? null; // stable diffs against the last stable tag, main against the newest tag of either channel
    const rv =
      !main && !explicit && opts.releaseVersion && !tags.includes(`${component}/v${opts.releaseVersion}`) ? parseVersion(opts.releaseVersion) : undefined;
    if (rv && prev && compareSemver(rv, parseTag(prev)!.version) <= 0)
      throw new Error(`${component}: releaseVersion ${opts.releaseVersion} is not above ${prev}`);
    const mains = tags
      .map((t) => parseTag(t))
      .filter((p) => p?.component === component && p.version.main !== undefined)
      .map((p) => p!.version);
    // Main channel: releaseVersion above the last stable tag is the base of every -main.N, and the first one tags all components.
    const lastStable = lastTag(component, tags, true);
    const mrv =
      main && !explicit && opts.releaseVersion && !tags.includes(`${component}/v${opts.releaseVersion}`) ? parseVersion(opts.releaseVersion) : undefined;
    if (mrv && lastStable && compareSemver(mrv, parseTag(lastStable)!.version) <= 0)
      throw new Error(`${component}: releaseVersion ${opts.releaseVersion} is not above ${lastStable}`);
    const mainBase = mrv && (!lastStable || compareSemver(mrv, parseTag(lastStable)!.version) > 0) ? mrv : undefined;
    const firstOfBase = !!mainBase && !mains.some((v) => v.major === mainBase.major && v.minor === mainBase.minor && v.patch === mainBase.patch);
    // No tag yet counts as changed.
    if (prev && !rv && !firstOfBase) {
      const changed = deps.changedFiles(prev);
      // deploy/<component>/ (setup.sh, service, env example, runbook) is copied into that component's bundle, but is no workspace.
      const shipsDeploy = changed?.some((f) => f.startsWith(`deploy/${component}/`));
      if (!shipsDeploy && !deps.affected(releaseFiles(changed)).includes(component)) continue;
    }
    const prevV = prev ? parseTag(prev)!.version : undefined;
    let next: Semver;
    if (main) {
      const core = explicit ?? mainBase ?? (prevV?.main !== undefined ? prevV : prevV ? bumpVersion(prevV, opts.bump ?? "patch") : FIRST_VERSION);
      const used = mains.filter((v) => v.major === core.major && v.minor === core.minor && v.patch === core.patch).map((v) => v.main!);
      next = { major: core.major, minor: core.minor, patch: core.patch, main: Math.max(0, ...used) + 1 };
    } else {
      // Stable takes the core of the newest main prerelease above the last stable tag, else bumps.
      const pre = mains
        .filter((v) => !prevV || compareSemver({ ...v, main: undefined }, prevV) > 0)
        .sort(compareSemver)
        .pop();
      next =
        explicit ?? rv ?? (pre ? { major: pre.major, minor: pre.minor, patch: pre.patch } : prevV ? bumpVersion(prevV, opts.bump ?? "patch") : FIRST_VERSION);
    }
    if (prevV && compareSemver(next, prevV) <= 0) throw new Error(`${component}: version ${formatVersion(next)} is not above ${prev}`);
    const version = formatVersion(next);
    const tag = `${component}/v${version}`;
    if (tags.includes(tag)) throw new Error(`tag ${tag} already exists`);
    items.push({ component, previousTag: prev, version, tag, commits: deps.commits(prev), first: !prev });
  }
  return items;
}

/**
 * Push all tags in ONE `git push --atomic`: all land or none, so a rejected ref leaves no orphan tag on the remote. Never a branch.
 * On failure the local tags (created by the caller just before) are deleted and the error names the rejected ref from git's output.
 * Build rule: CI builds through workflow_call (release-main.yml, release-stable.yml), so the tag trigger is not needed there. GitHub fires no
 * tag-triggered workflow when one push carries more than 3 tags, so the manual CLI dispatches release.yml per tag in that case (dispatchTagBuilds).
 */
export function pushTagsAtomically(git: (...args: string[]) => unknown, remote: string, tags: string[]): void {
  try {
    git("push", "--atomic", remote, ...tags.map((t) => `refs/tags/${t}`));
  } catch (err) {
    for (const tag of tags) {
      try {
        git("tag", "-d", tag);
      } catch {
        // already gone
      }
    }
    const out = String((err as { stderr?: unknown }).stderr ?? (err as Error).message);
    const rejected = out
      .split("\n")
      .filter((l) => /rejected|\[remote|failed/i.test(l) || l.includes("!"))
      .join("; ")
      .trim();
    throw new Error(`atomic tag push to ${remote} failed, local tags removed (${tags.join(", ")}): ${rejected || out.trim()}`);
  }
}

export interface DispatchResult {
  dispatched: string[];
  failed: string[];
  commands: string[];
}

/**
 * After a manual push of more than 3 tags (GitHub starts no tag-triggered build for those), run `gh workflow run release.yml -f tag=<tag>` per tag.
 * With 3 or fewer tags the tag trigger fires, so nothing is dispatched (it would build twice). A failure never stops the loop; the failed tags
 * come back with the exact command to run by hand. The tags stay on the remote.
 */
export function dispatchTagBuilds(gh: (...args: string[]) => unknown, tags: string[]): DispatchResult {
  const res: DispatchResult = { dispatched: [], failed: [], commands: [] };
  if (tags.length <= 3) return res;
  for (const tag of tags) {
    try {
      gh("workflow", "run", "release.yml", "-f", `tag=${tag}`);
      res.dispatched.push(tag);
    } catch {
      res.failed.push(tag);
      res.commands.push(`gh workflow run release.yml -f tag=${tag}`);
    }
  }
  return res;
}

export function formatPlan(items: ReleaseItem[]): string {
  if (!items.length) return "Nothing to release: no component changed since its last tag.";
  return items
    .map((i) => {
      const head = i.first ? `${i.component}: no tag yet -> ${i.tag} (first release)` : `${i.component}: ${i.previousTag} -> ${i.tag}`;
      const shown = i.commits.slice(0, 15).map((c) => `    ${c}`);
      if (i.commits.length > 15) shown.push(`    … and ${i.commits.length - 15} more`);
      return [head, `  ${i.commits.length} commit(s):`, ...shown].join("\n");
    })
    .join("\n\n");
}
