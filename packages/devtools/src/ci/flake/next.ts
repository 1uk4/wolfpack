/** `flake next`: rank the confirmed flaky tests and pick the one to fix now. */
import { DATA_WARNING, type Dossier } from "./dossier.js";
import { type Change, readLanded, readRenames } from "./history.js";
import { type Attempt, readFlakeLog, type Sighting } from "./log.js";
import { clean, testId } from "./parse.js";
import type { FlakePort } from "./port.js";
import { isProtected } from "./protected.js";

const CONFIG = "vitest.config.ts";
const TIMEOUT = /Test timed out in \d+ms/;

/** The file comes from a CI log: only a plain path inside the repo is ever looked up. */
const inRepo = (file: string): boolean => file !== "" && !file.startsWith("/") && !file.startsWith("-") && !file.split("/").includes("..");

export const flakeIds = (body: string): string[] => [...body.matchAll(/flake-id:\s*([\w-]+)/g)].map((m) => m[1] ?? "");

/** Ids named by a `flake-id: <id>` line in any open PR of this repository; anyone can open one from a fork. */
export function idsWithOpenPr(port: FlakePort): Set<string> {
  const out = port.gh(["pr", "list", "--state", "open", "--limit", "200", "--json", "body,isCrossRepository"]);
  const prs = (JSON.parse(out) as { body: string; isCrossRepository: boolean }[]).filter((pr) => !pr.isCrossRepository);
  return new Set(prs.flatMap((pr) => flakeIds(pr.body)));
}

const time = (record: { date: string }): number => Date.parse(record.date);

/** git's output, or undefined when it fails. */
export function tryGit(port: FlakePort, args: string[]): string | undefined {
  try {
    return port.git(args);
  } catch {
    return undefined;
  }
}

const fullName = (port: FlakePort, ref: string): string => tryGit(port, ["rev-parse", "--symbolic-full-name", ref])?.trim() ?? "";

/** The branch a remote-tracking ref such as origin/wolf/x stands for. */
export function trackedBranch(port: FlakePort, ref: string, remotes: string[]): string | undefined {
  const full = fullName(port, ref);
  const remote = remotes.find((r) => r && full.startsWith(`refs/remotes/${r}/`));
  return remote && full.slice(`refs/remotes/${remote}/`.length);
}

interface Test {
  ids: Set<string>;
  list: Sighting[];
}

/**
 * When each test was last fixed by a PR of this repository merged into the base's branch: a fix made outside the loop
 * leaves no attempt in the log. Asked only as far back as the oldest sighting: an earlier merge changes nothing.
 */
export function mergedFixes(port: FlakePort, base: string, tests: Test[], warn = port.warn): (test: Test) => number {
  const branch = trackedBranch(port, base, port.git(["remote"]).split("\n")) ?? /^refs\/heads\/(.+)/.exec(fullName(port, base))?.[1];
  const fixed = new Map<string, number>();
  if (!branch) warn(`not looking for merged fixes: ${clean(base)} is not a branch`);
  else {
    const oldest = new Date(Math.min(...tests.flatMap((t) => t.list.map(time)))).toISOString().slice(0, 10);
    const query = ["--state", "merged", "--base", branch, "--search", `flake-id in:body merged:>=${oldest}`];
    const out = port.gh(["pr", "list", ...query, "--limit", "200", "--json", "body,isCrossRepository,mergedAt"]);
    for (const pr of JSON.parse(out) as { body: string; isCrossRepository: boolean; mergedAt: string }[]) {
      if (pr.isCrossRepository) continue;
      for (const id of flakeIds(pr.body)) fixed.set(id, Math.max(fixed.get(id) ?? -Infinity, Date.parse(pr.mergedAt)));
    }
  }
  return (test) => Math.max(-Infinity, ...[...test.ids].flatMap((id) => fixed.get(id) ?? []));
}

/** The log's confirmed sightings, one entry per test: by its current path and name, whatever path each failure was seen under. */
export function groupTests(port: FlakePort, opts: { log: string; base: string }) {
  const { sightings, attempts } = readFlakeLog(port, opts.log);
  const confirmed = [...sightings.values()].filter((s) => s.status === "confirmed" && inRepo(s.file));
  if (!confirmed.length) return [];

  const renames = readRenames(port, opts.base);
  const byTest = new Map<string, { file: string; name: string; list: Sighting[] }>();
  for (const s of confirmed) {
    const file = renames.current(s.file, time(s));
    if (!file) continue;
    const key = `${file}\n${s.name}`;
    const test = byTest.get(key) ?? { file, name: s.name, list: [] };
    test.list.push(s);
    byTest.set(key, test);
  }
  return [...byTest.values()].map((test) => {
    const paths = renames.paths(test.file);
    // A sighting's own id is left out when its path is in use again: it now names another test.
    const ids = new Set([...paths.map((p) => testId(p, test.name)), ...test.list.filter((s) => paths.includes(s.file)).map((s) => s.testId)]);
    return { ...test, ids, past: attempts.filter((a) => ids.has(a.testId)).sort((a, b) => time(a) - time(b)), renames };
  });
}

export function nextFlake(port: FlakePort, opts: { log: string; base: string }): Dossier | undefined {
  const tests = groupTests(port, opts);
  const renames = tests[0]?.renames;
  if (!renames) return undefined;

  const landed = readLanded(port, opts.base);
  // Each path is resolved as of just before the commit, so a path's later reuse is another file.
  const changesTo = (file: string, after: number): Change[] =>
    landed.filter((c) => time(c) > after && c.paths.some((p) => p === file || renames.current(p, time(c) - 1) === file));
  const withPr = idsWithOpenPr(port);
  const mergedAt = mergedFixes(port, opts.base, tests);

  const candidates = tests.flatMap((test) => {
    const { file, name, list: all, ids, past } = test;
    // A fix wipes the slate: only what happened after it counts.
    const fixedAt = Math.max(mergedAt(test), ...past.filter((a) => a.outcome === "fixed").map(time));
    const since = past.filter((a) => time(a) > fixedAt);
    const parked = since.some((a) => a.outcome === "parked") || since.filter((a) => a.outcome === "failed").length >= 2;
    const list = all.filter((s) => time(s) > fixedAt).sort((a, b) => time(b) - time(a));
    const last = list[0];
    if (!last || parked || [...ids].some((id) => withPr.has(id))) return [];
    if (isProtected(file)) {
      port.warn(`passing over ${clean(file)} > ${clean(name)}: a fix there cannot be proven (protected file)`);
      return [];
    }
    // Only the slow project's timeout has been raised in the config; a default-project timeout is still live.
    const reason: Dossier["reason"] = changesTo(file, time(last)).length
      ? "file changed"
      : last.project === "slow" && TIMEOUT.test(last.error) && changesTo(CONFIG, time(last)).length
        ? "test config changed"
        : undefined;
    return [{ file, name, list, last, past, commits: changesTo(file, time(list.at(-1)!)), reason }];
  });
  candidates.sort((a, b) => Number(!!a.reason) - Number(!!b.reason) || b.list.length - a.list.length || time(b.last) - time(a.last));

  const top = candidates[0];
  if (!top) return undefined;
  const shown = top.list.slice(0, 5);
  const movedFrom = [...new Set(top.list.map((s) => s.file).filter((f) => f !== top.file))].map(clean);
  return {
    id: testId(top.file, top.name),
    file: clean(top.file),
    ...(movedFrom.length && { movedFrom }),
    project: clean(top.last.project),
    possiblyFixed: !!top.reason,
    reason: top.reason,
    sightings: shown.map((s) => ({ date: clean(s.date), url: clean(s.url) })),
    sightingsTotal: top.list.length,
    commits: top.commits.slice(0, 10).map(({ sha, date, subject }) => ({ sha, date, subject })),
    commitsTotal: top.commits.length,
    attempts: top.past.map((a) => ({ date: clean(a.date), outcome: a.outcome })),
    ciLogData: { warning: DATA_WARNING, name: clean(top.name), errors: shown.map((s) => clean(s.error)) },
  };
}
