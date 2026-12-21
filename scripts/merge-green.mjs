// Merge a PR into its working branch once CI is green and its text is privacy-clean (work-wolfpack-T6eMev5).
//   node scripts/merge-green.mjs <pr> [--repo owner/name] [--expect-base <branch>] [--release-branch stable] [--no-wait]
// Waits for CI, reruns a failed check once when it is listed in infra/known-flakes.txt, refuses on a red CI, on a term
// from infra/privacy-denylist.txt (plus the file named by WOLFPACK_PRIVACY_DENYLIST, kept outside git) in a commit
// message, the PR title or body, and on a PR whose base is the release branch. Merges with a merge commit.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDenylist } from "./check-private-terms.mjs";

const PENDING = new Set(["IN_PROGRESS", "QUEUED", "PENDING", "WAITING"]);
const OK = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

/** One name per line, `#` comments. */
export const parseFlakes = (text) => text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

/** "Merge branch 'x' into y", "Merge remote-tracking branch 'origin/x'", "Merge pull request #n from o/x": any branch name. */
export const isMergeSubject = (s) =>
	/^Merge (remote-tracking )?branch '[^']+'( of \S+)?( into \S+)?$/.test(s) || /^Merge pull request #\d+ from \S+/.test(s);

/** Labels of the rules that match any of the texts (never the pattern). */
export function privateHits(texts, rules) {
	const hits = new Set();
	for (const t of texts) for (const r of rules) if (r.re.test(t)) hits.add(r.label);
	return [...hits];
}

/** checks: [{name, state}]; rerun: names already rerun. Returns {action: "wait"|"rerun"|"merge"|"refuse", reason?, names?}. */
export function decide({ checks, base, expectBase, releaseBranch = "stable", texts, rules, flakes, rerun = [] }) {
	if (base === releaseBranch) return { action: "refuse", reason: `base is the release branch ${releaseBranch}; the owner merges releases` };
	if (expectBase && base !== expectBase) return { action: "refuse", reason: `PR base is ${base}, expected ${expectBase}` };
	const hits = privateHits(texts, rules);
	if (hits.length) return { action: "refuse", reason: `private term in commit message, title or body (${hits.join(", ")})` };
	if (checks.length === 0 || checks.some((c) => PENDING.has(c.state))) return { action: "wait" };
	const bad = checks.filter((c) => !OK.has(c.state));
	if (bad.length === 0) return { action: "merge" };
	const retry = bad.filter((c) => flakes.includes(c.name) && !rerun.includes(c.name));
	if (retry.length === bad.length) return { action: "rerun", names: retry.map((c) => c.name) };
	return { action: "refuse", reason: `CI not green: ${bad.map((c) => `${c.name}:${c.state}`).join(", ")}` };
}

const gh = (args) => execFileSync("gh", args, { encoding: "utf8" });

function main(argv) {
	let pr, repo, expectBase, releaseBranch = "stable", wait = true;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--repo") repo = argv[++i];
		else if (argv[i] === "--expect-base") expectBase = argv[++i];
		else if (argv[i] === "--release-branch") releaseBranch = argv[++i];
		else if (argv[i] === "--no-wait") wait = false;
		else if (!pr && /^\d+$/.test(argv[i])) pr = argv[i];
		else throw new Error(`unknown argument: ${argv[i]}`);
	}
	if (!pr) throw new Error("usage: merge-green.mjs <pr> [--repo owner/name]");
	const r = repo ? ["--repo", repo] : [];
	const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const read = (p) => (p && existsSync(p) ? readFileSync(p, "utf8") : "");
	const rules = parseDenylist(`${read(resolve(root, "infra/privacy-denylist.txt"))}\n${read(process.env.WOLFPACK_PRIVACY_DENYLIST)}`);
	const flakes = parseFlakes(read(resolve(root, "infra/known-flakes.txt")));
	const rerun = [];
	for (let n = 0; n < 80; n++) {
		const view = JSON.parse(gh(["pr", "view", pr, ...r, "--json", "state,baseRefName,headRefName,title,body,commits,statusCheckRollup"]));
		if (view.state === "MERGED") return console.log(`#${pr} already merged`);
		const checks = JSON.parse(gh(["pr", "checks", pr, ...r, "--json", "name,state"]) || "[]");
		const texts = [view.title, view.body, ...view.commits.map((c) => `${c.messageHeadline}\n${c.messageBody}`)];
		const d = decide({ checks, base: view.baseRefName, expectBase, releaseBranch, texts, rules, flakes, rerun });
		if (d.action === "refuse") {
			console.error(`#${pr} NOT merged: ${d.reason}`);
			process.exit(1);
		}
		if (d.action === "merge") {
			console.log(`Merging #${pr} (${view.headRefName} → ${view.baseRefName})`);
			gh(["pr", "merge", pr, ...r, "--merge"]);
			return console.log(`#${pr} merged`);
		}
		if (d.action === "rerun") {
			rerun.push(...d.names);
			const run = (view.statusCheckRollup ?? []).find((c) => d.names.includes(c.name))?.detailsUrl?.match(/runs\/(\d+)/)?.[1];
			if (run) gh(["run", "rerun", run, "--failed", ...r]);
		}
		if (!wait) {
			console.error(`#${pr} NOT merged: CI not finished`);
			process.exit(1);
		}
		execFileSync("sleep", ["30"]);
	}
	console.error(`#${pr} NOT merged: CI did not finish in time`);
	process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
