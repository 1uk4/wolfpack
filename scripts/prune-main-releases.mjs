#!/usr/bin/env node
/**
 * Prune old main-channel pre-releases: tags `<component>/vX.Y.Z-main.N`. Keeps the newest `keep` (default 3) per component and
 * never touches stable releases, non-prerelease releases, or a tag the current main.json manifest references.
 *   node scripts/prune-main-releases.mjs [--apply] [--keep 3] [--repo owner/name]
 * Default is a dry run (prints what would go). --apply deletes each release and its tag via the GitHub CLI (needs GH_TOKEN,
 * contents: write).
 *
 * Updater race: keep-3 means the previous newest tag per component survives a publish, so a host that read main.json just before
 * this publish can still download the tag it was pointed at. Only tags more than 3 publishes old are removed.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const MAIN_TAG_RE = /^([a-z0-9]+)\/v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-main\.([1-9]\d*)$/;

/**
 * releases = [{ tag, isPrerelease }]; protectedTags = tags to keep regardless. Returns the tags to delete, sorted.
 * maxDeletes (optional) caps the result to the oldest N by version, so the newest prunable tags wait for a later run.
 */
export function selectPrunable(releases, { keep = 3, protectedTags = [], maxDeletes = Infinity } = {}) {
  const byComp = {};
  for (const r of releases) {
    const m = MAIN_TAG_RE.exec(r.tag);
    if (!m || !r.isPrerelease) continue;
    (byComp[m[1]] ??= []).push({ tag: r.tag, k: [+m[2], +m[3], +m[4], +m[5]] });
  }
  const keepSet = new Set(protectedTags);
  const cmp = (a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2] || a.k[3] - b.k[3];
  const candidates = [];
  for (const list of Object.values(byComp)) {
    list.sort((a, b) => cmp(b, a));
    for (const x of list.slice(keep)) if (!keepSet.has(x.tag)) candidates.push(x);
  }
  candidates.sort(cmp);
  return candidates
    .slice(0, maxDeletes)
    .map((x) => x.tag)
    .sort();
}

/**
 * Tags the manifest references. Throws on a manifest we cannot trust (no/empty components, an entry without a string tag, or a
 * sha that differs from `env.EXPECTED_SHA` (the published head) when both are present), so the caller deletes nothing.
 */
export function manifestProtectedTags(manifest, env = {}) {
  const entries = Object.values(manifest?.components ?? {});
  if (entries.length === 0) throw new Error("main.json has no components: refusing to prune");
  for (const c of entries) if (typeof c?.tag !== "string" || !c.tag) throw new Error("main.json has a component without a tag: refusing to prune");
  const sha = manifest.sha ?? manifest.commit;
  if (env.EXPECTED_SHA && typeof sha === "string" && sha !== env.EXPECTED_SHA)
    throw new Error(`main.json sha ${sha} is not EXPECTED_SHA ${env.EXPECTED_SHA}: refusing to prune`);
  return entries.map((c) => c.tag);
}

const LIMIT = 1000;

function cli(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${r.stderr || r.error}`);
  return r.stdout;
}

function main(argv) {
  const apply = argv.includes("--apply");
  const val = (f) => argv[argv.indexOf(f) + 1];
  const keep = argv.includes("--keep") ? Number(val("--keep")) : 3;
  if (!Number.isInteger(keep) || keep < 1) throw new Error("--keep must be a positive integer");
  const maxDeletes = argv.includes("--max-deletes") ? Number(val("--max-deletes")) : 60;
  if (!Number.isInteger(maxDeletes) || maxDeletes < 1) throw new Error("--max-deletes must be a positive integer");
  const repoArgs = argv.includes("--repo") ? ["--repo", val("--repo")] : [];
  const releases = JSON.parse(cli(["release", "list", ...repoArgs, "--limit", String(LIMIT), "--json", "tagName,isPrerelease"])).map((r) => ({
    tag: r.tagName,
    isPrerelease: r.isPrerelease,
  }));
  // A manifest we cannot read means we cannot know what is referenced: fail rather than guess.
  const manifest = JSON.parse(cli(["release", "download", "main-manifest", ...repoArgs, "-p", "main.json", "-O", "-"]));
  if (releases.length >= LIMIT) console.warn(`::warning::release list hit --limit ${LIMIT}: older pre-releases may be missed`);
  const protectedTags = manifestProtectedTags(manifest, process.env);
  const total = selectPrunable(releases, { keep, protectedTags }).length;
  const doomed = selectPrunable(releases, { keep, protectedTags, maxDeletes });
  console.log(`${apply ? "deleting" : "would delete"} ${doomed.length} main pre-release(s)`);
  let failed = 0;
  for (const tag of doomed) {
    console.log(`  ${tag}`);
    if (!apply) continue;
    try {
      cli(["release", "delete", tag, ...repoArgs, "--cleanup-tag", "--yes"]);
    } catch (e) {
      failed++;
      console.error(String(e.message ?? e));
    }
  }
  if (apply) console.log(`pruned ${doomed.length - failed} of ${total}; ${total - doomed.length} left for the next run`);
  if (failed) throw new Error(`${failed} of ${doomed.length} deletes failed`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message ?? e));
    process.exit(1);
  }
}
