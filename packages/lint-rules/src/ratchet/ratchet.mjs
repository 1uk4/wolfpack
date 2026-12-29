// Counted limits that only shrink: <limit>.json beside this file holds each package's total. See ../../README.md.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { CANARY, COUNTS } from "../canary.mjs";
import { glob } from "../glob.mjs";
import { lintCanary, repoFiles, SOURCE } from "../lint-run.mjs";

const LIMITS = { comments: "comment lines", "lint-disables": "lint disable comments", "bare-matchers": "bare matchers" };
const fileOf = (limit) => `packages/lint-rules/ratchet/${limit}.json`;
const counted = (file) => SOURCE.test(file);
const WORK_ITEM = /\bwork-[a-z][a-z0-9-]*-[A-Za-z0-9]{7}\b/;

class Refused extends Error {}

function git(root, ...args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}
function list(root, ...args) {
  const out = git(root, ...args, "-z");
  if (out === undefined) throw new Refused(`counted limits: git ${args.join(" ")} failed`);
  return out.split("\0").filter(Boolean);
}

/**
 * The commit a change is compared with: a pull request's merge commit has it as first parent; else the merge base with
 * what CI's event names, locally with origin's copy of the workspace's home branch, else origin's default branch.
 * `required`: CI named a base, or should have, so not finding it is an error.
 */
function baseCommit(root, env) {
  const commit = (rev) => git(root, "rev-parse", "--verify", "-q", `${rev}^{commit}`)?.trim();
  const mergeBase = (target) => (target ? git(root, "merge-base", target, "HEAD")?.trim() : undefined);
  if (!env.GITHUB_EVENT_PATH) {
    const file = join(root, "workspace.yaml");
    const home = existsSync(file) ? /^\s*homeBranch:\s*["']?([^\s"'#]+)/m.exec(readFileSync(file, "utf8"))?.[1] : undefined;
    return { base: (home && mergeBase(`origin/${home}`)) || mergeBase("origin/HEAD"), required: false };
  }
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const change = event.pull_request ?? event.merge_group;
  if (event.pull_request) {
    const head = event.pull_request.head?.sha;
    const second = commit("HEAD^2");
    if (second && (!head || head === second)) return { base: commit("HEAD^1"), required: true };
  }
  // Manual and scheduled runs have no `before`, and the first push of a branch has an all-zero one.
  if (!change && /^0*$/.test(event.before ?? "")) return { base: undefined, required: false };
  return { base: mergeBase(change ? (change.base?.sha ?? change.base_sha) : event.before), required: true };
}

/** Each limit's count per file from a canary run; and the files of `files` it did not reach, which would go uncounted. */
function countsFrom(files, diagnostics) {
  const missed = new Set(files);
  const counts = Object.fromEntries(Object.keys(LIMITS).map((limit) => [limit, {}]));
  for (const d of diagnostics) {
    if (d.message === CANARY && d.code === "wp(boundaries)") missed.delete(d.filename);
    if (!d.message.startsWith(COUNTS) || !files.has(d.filename)) continue;
    for (const [limit, n] of Object.entries(JSON.parse(d.message.slice(COUNTS.length)))) counts[limit][d.filename] = n;
  }
  return { counts, missed: [...missed] };
}

/** The same counts for `files` as they were at `base`: the same parser, on a copy in a temporary folder. */
function countsAt(root, base, files) {
  if (files.length === 0) return countsFrom(new Set(), []);
  const tmp = mkdtempSync(join(tmpdir(), "counted-limits-"));
  try {
    const write = (file, text) => {
      mkdirSync(dirname(join(tmp, file)), { recursive: true });
      writeFileSync(join(tmp, file), text);
    };
    for (const file of files) write(file, git(root, "show", `${base}:${file}`));
    write("pnpm-workspace.yaml", "");
    const plugin = fileURLToPath(new URL("../index.mjs", import.meta.url));
    write(".oxlintrc.json", JSON.stringify({ jsPlugins: [plugin], categories: { correctness: "off" }, rules: { "wp/boundaries": "error" } }));
    const oxlint = join(dirname(createRequire(import.meta.url).resolve("oxlint/package.json")), "bin/oxlint");
    write("package.json", JSON.stringify({ scripts: { lint: `"${process.execPath}" "${oxlint}"` } }));
    const run = lintCanary(tmp);
    if (run.error) throw new Refused(run.error);
    // A base file the parser rejects has no count, so all it holds now counts as added.
    return countsFrom(new Set(files), run.diagnostics);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The package a file belongs to: the workspace package around it, else its top-level folder ("." at the root). */
function packageOf(root, files) {
  const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const block = /^packages:\s*\n((?:[ \t]*(?:-.*|#.*)?\n)*)/m.exec(`${workspace}\n`)?.[1] ?? "";
  const globs = [...block.matchAll(/^\s*-\s*["']?([^"'#\s]+)/gm)].map((m) => glob(m[1]));
  const packages = files
    .filter((f) => posix.basename(f) === "package.json")
    .map((f) => posix.dirname(f))
    .filter((dir) => globs.some((matches) => matches(dir)))
    .sort((a, b) => b.length - a.length);
  return (file) => packages.find((dir) => file.startsWith(`${dir}/`)) ?? (file.includes("/") ? file.slice(0, file.indexOf("/")) : ".");
}

function totals(counts, owner) {
  const sums = {};
  for (const [file, n] of Object.entries(counts)) if (n > 0) sums[owner(file)] = (sums[owner(file)] ?? 0) + n;
  return sums;
}

const keyOf = (raise) => JSON.stringify([raise.package, raise.lines, raise.reason]);

function parse(limit, text, where = fileOf(limit)) {
  const refuse = (problem) => {
    throw new Refused(`${where}: ${problem}`);
  };
  if (/^(<{7}|>{7})/m.test(text)) refuse("has merge conflict markers; resolve them, keeping both sides' raises");
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    refuse(`is not valid JSON: ${error.message}`);
  }
  const { totals: stored, raises } = value ?? {};
  if (!stored || typeof stored !== "object" || !Array.isArray(raises)) refuse('needs "totals" and "raises"');
  if (Object.values(stored).some((n) => !Number.isInteger(n) || n < 1)) refuse("a total is not a positive whole number");
  if (raises.some((r) => !r?.package || !Number.isInteger(r.lines) || r.lines < 1 || !WORK_ITEM.test(r.reason)))
    refuse('a raise needs "package", a positive "lines" and a "reason" naming its work item (work-<domain>-<id>)');
  if (new Set(raises.map(keyOf)).size < raises.length) refuse("the same raise stands twice; give each its own reason");
  return { totals: stored, raises };
}

const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)));
const render = ({ totals: stored, raises }) => `${JSON.stringify({ totals: sorted(stored), raises }, null, 2)}\n`;

/** What new raises allow per package, never more than its raises' sum grew: an edited one is not granted again. */
function newRaises(before, now) {
  const old = new Set(before.raises.map(keyOf));
  const added = {};
  const grown = {};
  for (const r of before.raises) grown[r.package] = (grown[r.package] ?? 0) - r.lines;
  for (const r of now.raises) {
    grown[r.package] = (grown[r.package] ?? 0) + r.lines;
    if (!old.has(keyOf(r))) added[r.package] = (added[r.package] ?? 0) + r.lines;
  }
  return Object.fromEntries(Object.entries(added).map(([name, n]) => [name, Math.max(0, Math.min(n, grown[name]))]));
}

/** What this change adds to each package, judged by the files it touches, against the raises it makes. */
function changeProblems(root, base, counts, owner, read) {
  const errors = [];
  const changed = [
    ...new Set([...list(root, "diff", "--name-only", "--no-renames", base), ...list(root, "ls-files", "--others", "--exclude-standard")]),
  ].filter(counted);
  const existed = new Set(list(root, "ls-tree", "-r", "--name-only", base));
  const limits = Object.keys(LIMITS).filter((limit) => existed.has(fileOf(limit)));
  if (limits.length === 0) return errors;
  const before = countsAt(
    root,
    base,
    changed.filter((f) => existed.has(f)),
  );
  const baseOwner = packageOf(root, [...existed]);
  const present = new Set(repoFiles(root).map(owner));
  const moved = new Map();
  const renames = list(root, "diff", "--name-status", "--diff-filter=R", "-M", base);
  for (let i = 0; i < renames.length; i += 3) {
    const [from, to] = [baseOwner(renames[i + 1]), owner(renames[i + 2])];
    if (!present.has(from)) moved.set(from, !moved.has(from) || moved.get(from) === to ? to : from);
  }
  const home = (name) => moved.get(name) ?? name;
  for (const limit of limits) {
    const what = LIMITS[limit];
    const stored = read(limit);
    if (!stored) continue; // reported as missing
    const was = parse(limit, git(root, "show", `${base}:${fileOf(limit)}`), `${fileOf(limit)} at the base commit`);
    for (const [from, to] of moved) if (from !== to && was.totals[from]) was.totals[to] = (was.totals[to] ?? 0) + was.totals[from];
    const raised = newRaises(was, stored);
    const rise = {};
    const files = {};
    for (const file of changed) {
      const [now, then] = [counts[limit][file] ?? 0, before.counts[limit][file] ?? 0];
      const name = owner(file);
      const from = home(baseOwner(file));
      rise[name] = (rise[name] ?? 0) + now;
      rise[from] = (rise[from] ?? 0) - then;
      if (now > then) (files[name] ??= []).push(`${file} +${now - then}`);
    }
    for (const name of new Set([...Object.keys(rise), ...Object.keys(stored.totals)])) {
      const number = (stored.totals[name] ?? 0) - (was.totals[name] ?? 0);
      // The entry, not the stored number, is what covers: two branches raising the same number merge into one step.
      const allowed = raised[name] ?? 0;
      if (number > allowed)
        errors.push(`${fileOf(limit)}: ${name} was raised by ${number} without a reason for all of it; add { "package", "lines", "reason" } to "raises"`);
      if ((rise[name] ?? 0) > allowed)
        errors.push(
          `${limit}: ${name} rose by ${rise[name]} ${what}${allowed ? `, and the raise covers ${allowed}` : ""} (${files[name]?.join(", ") ?? "files that changed package"}). ` +
            `Either remove ${what} elsewhere in ${name}, or raise its number in ${fileOf(limit)} by hand with a reason, which the reviewer checks.` +
            (limit === "bare-matchers" ? " Instead, name the expected error in toThrow(...), or assert the value itself." : ""),
        );
    }
  }
  return errors;
}

/**
 * `mode` "check" compares, "update" lowers stored numbers to the real totals, "create" writes the first count file
 * of `rule`.
 * @returns {{ errors: string[], notes: string[] }}
 */
export function ratchet(root, options = {}) {
  try {
    return limitsOf(root, options);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { errors: [error.message], notes: [] };
  }
}

function limitsOf(root, { mode = "check", rule: only, env = process.env, run = lintCanary(root) }) {
  const errors = [];
  const notes = [];
  if (run.error) return { errors: [run.error], notes };
  const files = repoFiles(root);
  const { counts, missed } = countsFrom(new Set(files.filter(counted)), run.diagnostics);
  if (missed.length)
    return {
      errors: [`counted limits: the lint script does not reach or cannot parse ${missed.length} source file(s): ${missed.slice(0, 5).join(", ")}`],
      notes,
    };
  const { base, required } = baseCommit(root, env);
  const owner = packageOf(root, files);
  const read = (limit) => (existsSync(join(root, fileOf(limit))) ? parse(limit, readFileSync(join(root, fileOf(limit)), "utf8")) : undefined);
  const write = (limit, value) => {
    mkdirSync(dirname(join(root, fileOf(limit))), { recursive: true });
    writeFileSync(join(root, fileOf(limit)), render(value));
  };
  const atBase = (limit) => base && git(root, "show", `${base}:${fileOf(limit)}`);

  if (mode === "create") {
    if (!LIMITS[only]) errors.push(`no such counted limit: ${only} (${Object.keys(LIMITS).join(", ")})`);
    else if (read(only) || atBase(only) !== undefined || git(root, "show", `HEAD:${fileOf(only)}`) !== undefined)
      errors.push(`${fileOf(only)} already exists (here, at HEAD or at the base commit); a total is only raised by hand, with a reason`);
    else write(only, { totals: totals(counts[only], owner), raises: [] });
    return { errors, notes };
  }

  for (const limit of Object.keys(LIMITS)) {
    const stored = read(limit);
    if (!stored) {
      errors.push(`${fileOf(limit)} is missing: restore it (a new limit starts with pnpm check:rules --create ${limit})`);
      continue;
    }
    const now = totals(counts[limit], owner);
    const names = [...new Set([...Object.keys(now), ...Object.keys(stored.totals)])];
    const above = names.filter((n) => (stored.totals[n] ?? 0) > (now[n] ?? 0));
    if (mode === "update") {
      for (const name of above) {
        if (now[name]) stored.totals[name] = now[name];
        else delete stored.totals[name];
      }
      if (above.length) write(limit, stored);
      continue;
    }
    if (above.length) notes.push(`${limit}: stored above the total for ${above.join(", ")}; lower it with pnpm check:rules --update`);
    const below = names.filter((n) => (now[n] ?? 0) > (stored.totals[n] ?? 0));
    if (below.length) notes.push(`${limit}: total above the stored number for ${below.join(", ")}; only what a change adds itself fails it`);
    if (base && atBase(limit) === undefined) notes.push(`${fileOf(limit)} is not in the base commit, so this change was not compared`);
  }
  if (mode !== "check") return { errors, notes };
  if (base) {
    const compared = changeProblems(root, base, counts, owner, read);
    errors.push(...compared);
    return { errors: errors.map((e) => `${e} [compared with base ${base.slice(0, 7)}]`), notes };
  } else if (required) errors.push("counted limits: the base commit cannot be read; fetch the full history");
  else notes.push("counted limits: no base commit found, so what this change adds was not checked");
  return { errors, notes };
}
