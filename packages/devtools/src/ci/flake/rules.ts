/**
 * What a fix may not do to get a flaky test to pass: compares the changed files of two trees and names every weakening.
 * A heuristic against the likely shortcuts, not a proof. Known to pass: a weakened mock, `waitFor` around a negative assertion,
 * and an expected value changed in a separate fixture.
 */
import { emptyFacts, type Assertion, type Fact, type Facts, readFacts, type Timeout } from "./facts.js";
import { isProtected } from "./protected.js";
import type { Git } from "./state.js";

export interface RulesResult {
  violations: string[];
  changed: string[];
  /** Changed files no rule reads. */
  unchecked: string[];
}

/** A raise is accepted on the flaky test and the hooks of its file, when the fixer says why and a timeout was actually seen. */
export interface Evidence {
  text?: string | undefined;
  timedOut: boolean;
  file: string;
  /** As the flake log names it: "suite > test", the leaf name for console tests, "(file)" for the file itself. */
  name: string;
}

interface Change {
  status: string;
  from: string;
  to: string;
}

const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
function changes(git: Git, worktree: string, base: string, tree: string): Change[] {
  const fields = git(["-C", worktree, "diff-tree", "-r", "-z", "--name-status", "-M", base, tree]).split("\0").filter(Boolean);
  const found: Change[] = [];
  for (let i = 0; i < fields.length;) {
    const status = fields[i++]![0]!;
    const from = fields[i++]!;
    const to = status === "R" || status === "C" ? fields[i++]! : from;
    found.push({ status, from, to });
  }
  return found;
}

const scripts = (manifest: string): string => {
  const found = manifest ? ((JSON.parse(manifest) as { scripts?: Record<string, string> }).scripts ?? {}) : {};
  return JSON.stringify(Object.entries(found).sort());
};

/** The entries of `a` that have no partner in `b`, one for one. */
function extra<T extends Fact>(a: T[], b: T[]): T[] {
  const left = new Map<string, number>();
  for (const { key } of b) left.set(key, (left.get(key) ?? 0) + 1);
  return a.filter(({ key }) => {
    const n = left.get(key) ?? 0;
    left.set(key, n - 1);
    return n <= 0;
  });
}

/** Base assertions that are gone. Adding a missing `await` is not a change; dropping one is. */
function removed(base: Assertion[], fixed: Assertion[]): Assertion[] {
  const keyed = (list: Assertion[]): Assertion[] => list.map((a) => ({ ...a, key: `${a.awaited}\n${a.key}` }));
  const gone = extra(keyed(base), keyed(fixed));
  const spare = extra(keyed(fixed), keyed(base)).filter((a) => a.awaited);
  return gone.filter((a) => {
    const at = a.awaited ? -1 : spare.findIndex((s) => s.key === a.key.replace(/^false/, "true"));
    if (at >= 0) spare.splice(at, 1);
    return at < 0;
  });
}

/** Timeouts that are new, larger, or not a number and changed. */
function raised(base: Timeout[], fixed: Timeout[]): Timeout[] {
  const unused = [...base];
  const take = (match: (b: Timeout) => boolean): boolean => {
    const at = unused.findIndex(match);
    if (at >= 0) unused.splice(at, 1);
    return at >= 0;
  };
  const changed = fixed.filter((f) => !take((b) => b.owner === f.owner && b.value === f.value));
  return changed.filter((f) => !take((b) => b.owner === f.owner && f.ms !== undefined && b.ms !== undefined && b.ms >= f.ms));
}

const evidenced = (e: Evidence, file: string, t: Timeout): boolean =>
  !!e.text?.trim() && e.timedOut && file === e.file && (t.hook || t.owner === e.name || t.owner.endsWith(` > ${e.name}`));

export function checkRules(git: Git, worktree: string, base: string, tree: string, evidence: Evidence): RulesResult {
  const violations: string[] = [];
  const unchecked: string[] = [];
  const found = changes(git, worktree, base, tree);
  const show = (rev: string, path: string): string => git(["-C", worktree, "show", `${rev}:${path}`]);
  const sleeps = { base: [] as (Fact & { file: string })[], fixed: [] as (Fact & { file: string })[] };
  const env = { base: [] as (Fact & { file: string })[], fixed: [] as (Fact & { file: string })[] };
  const reject = (file: string, why: string, fact: { owner: string; text: string }): void => {
    violations.push(`${file}: ${why} in ${fact.owner || "(top level)"}: ${fact.text}`);
  };

  for (const { status, from, to } of found) {
    const paths = from === to ? [to] : [from, to];
    if (TEST_FILE.test(from) && (status === "D" || status === "R")) {
      violations.push(`${from}: test file ${status === "D" ? "deleted" : `renamed to ${to}`}`);
      continue;
    }
    const before = (): string => (status === "A" ? "" : show(base, from));
    const after = (): string => (status === "D" ? "" : show(tree, to));
    if (paths.some(isProtected)) {
      violations.push(`${to}: test, CI or tool configuration changed`);
      continue;
    }
    if (paths.some((p) => /(^|\/)package\.json$/.test(p)) && scripts(before()) !== scripts(after())) {
      violations.push(`${to}: package.json scripts changed`);
      continue;
    }
    if (!paths.some((p) => SOURCE.test(p))) {
      unchecked.push(to);
      continue;
    }
    const facts = (path: string, text: string): Facts => (SOURCE.test(path) ? readFacts(path, text) : emptyFacts());
    const was = facts(from, before());
    const is = facts(to, after());
    for (const t of extra(was.tests, is.tests)) reject(to, "test deleted, renamed, made conditional or its table changed", t);
    for (const o of extra(is.options, was.options)) reject(to, "test options that are not a plain literal", o);
    for (const l of extra(was.literals, is.literals)) reject(to, "literal value in a test file removed or changed", l);
    for (const s of extra(is.skips, was.skips)) reject(to, "skip or retry added", s);
    for (const a of removed(was.asserts, is.asserts)) reject(to, "assertion removed or changed", a);
    for (const r of extra(is.returns, was.returns)) reject(to, "early return added", r);
    // A wait that did not exist before may set its own limit; one that did may not raise it.
    const waits = new Set(was.waits);
    for (const t of raised(was.timeouts, is.timeouts))
      if (!(t.wait && !waits.has(t.wait)) && !evidenced(evidence, to, t))
        reject(to, "timeout raised (needs --timeout-evidence and an observed timeout, on the flaky test or its file's hooks)", t);
    const at = (list: Fact[], file: string) => list.map((f) => ({ ...f, file }));
    sleeps.base.push(...at(was.sleeps, from));
    sleeps.fixed.push(...at(is.sleeps, to));
    env.base.push(...at(was.env, from));
    env.fixed.push(...at(is.env, to));
  }
  for (const s of extra(sleeps.fixed, sleeps.base)) reject(s.file, "sleep added", s);
  for (const e of extra(env.fixed, env.base)) reject(e.file, "environment check added", e);
  return { violations, changed: found.map((c) => c.to), unchecked };
}
