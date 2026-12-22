#!/usr/bin/env node
/**
 * Prune old main-channel pre-releases: tags `<component>/vX.Y.Z-main.N`. Keeps the newest `keep` (default 3) per component and
 * never touches stable releases, non-prerelease releases, or a tag the current main.json manifest references.
 *   node scripts/prune-main-releases.mjs [--apply] [--keep 3] [--repo owner/name]
 * Default is a dry run (prints what would go). --apply deletes each release and its tag via the GitHub CLI (needs GH_TOKEN,
 * contents: write).
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const MAIN_TAG_RE = /^([a-z0-9]+)\/v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-main\.([1-9]\d*)$/;

/** releases = [{ tag, isPrerelease }]; protectedTags = tags to keep regardless. Returns the tags to delete, sorted. */
export function selectPrunable(releases, { keep = 3, protectedTags = [] } = {}) {
	const byComp = {};
	for (const r of releases) {
		const m = MAIN_TAG_RE.exec(r.tag);
		if (!m || !r.isPrerelease) continue;
		(byComp[m[1]] ??= []).push({ tag: r.tag, k: [+m[2], +m[3], +m[4], +m[5]] });
	}
	const keepSet = new Set(protectedTags);
	const out = [];
	for (const list of Object.values(byComp)) {
		list.sort((a, b) => b.k[0] - a.k[0] || b.k[1] - a.k[1] || b.k[2] - a.k[2] || b.k[3] - a.k[3]);
		for (const x of list.slice(keep)) if (!keepSet.has(x.tag)) out.push(x.tag);
	}
	return out.sort();
}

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
	const repoArgs = argv.includes("--repo") ? ["--repo", val("--repo")] : [];
	const releases = JSON.parse(cli(["release", "list", ...repoArgs, "--limit", "1000", "--json", "tagName,isPrerelease"])).map((r) => ({ tag: r.tagName, isPrerelease: r.isPrerelease }));
	// A manifest we cannot read means we cannot know what is referenced: fail rather than guess.
	const manifest = JSON.parse(cli(["release", "download", "main-manifest", ...repoArgs, "-p", "main.json", "-O", "-"]));
	const protectedTags = Object.values(manifest.components ?? {}).map((c) => c.tag);
	const doomed = selectPrunable(releases, { keep, protectedTags });
	console.log(`${apply ? "deleting" : "would delete"} ${doomed.length} main pre-release(s)`);
	for (const tag of doomed) {
		console.log(`  ${tag}`);
		if (apply) cli(["release", "delete", tag, ...repoArgs, "--cleanup-tag", "--yes"]);
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		main(process.argv.slice(2));
	} catch (e) {
		console.error(String(e.message ?? e));
		process.exit(1);
	}
}
