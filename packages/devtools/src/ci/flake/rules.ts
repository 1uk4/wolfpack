/**
 * What a fix may not do to get a flaky test to pass: compares the changed files of two trees and names every weakening.
 * A heuristic against the likely shortcuts, not a proof. Known to pass: a weakened mock, `waitFor` around a negative assertion,
 * an expected value changed in a separate fixture, and calls to imported assertion helpers, which are not tracked.
 * Nor is the hit marker of a delay (delay.ts) per test: it says the line ran somewhere in the test file's run.
 */
import { emptyFacts, type Assertion, type Fact, type Facts, readFacts, type Timeout } from "./facts.js";
import { isProtected } from "./protected.js";
import type { Git } from "./state.js";

export interface RulesResult {
  violations: string[];
  /** What may be a fix or a weakening: prove records them, and finish accepts them only listed in a draft PR. One line each. */
  flags: string[];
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

/** Base assertions that are gone and fixed ones that are new. Adding a missing `await` is not a change; dropping one is. */
function changedAsserts(base: Assertion[], fixed: Assertion[]): { gone: Assertion[]; added: Assertion[] } {
  const keyed = (list: Assertion[]): Assertion[] => list.map((a) => ({ ...a, key: `${a.awaited}\n${a.key}` }));
  const added = extra(keyed(fixed), keyed(base));
  const gone = extra(keyed(base), keyed(fixed)).filter((a) => {
    const at = a.awaited ? -1 : added.findIndex((s) => s.awaited && s.key === a.key.replace(/^false/, "true"));
    if (at >= 0) added.splice(at, 1);
    return at < 0;
  });
  return { gone, added };
}

/**
 * The new assertion that took each gone one's place: in the same test or function, under the same conditions, and awaited if it was.
 * None when the code turns up elsewhere (it was moved), or that owner has a new assertion under other conditions.
 */
function replacements({ gone, added }: ReturnType<typeof changedAsserts>): [Assertion, Assertion | undefined][] {
  const spare = added.filter((a) => a.checks);
  return gone.map((a) => {
    const contexts = new Set(gone.filter((g) => g.owner === a.owner).map((g) => g.context));
    const moved = added.some((n) => n.code === a.code || (n.owner === a.owner && !contexts.has(n.context)));
    const at = moved ? -1 : spare.findIndex((n) => n.owner === a.owner && n.context === a.context && (n.awaited || !a.awaited));
    return [a, at < 0 ? undefined : spare.splice(at, 1)[0]];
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

/**
 * For each raised wait limit, whether it may go without evidence: an owner may set as many of them freely as it gained waits.
 * "flag" when that owner also lost or rewrote one, so which limit belongs to the new wait cannot be told.
 */
function waitAllowance(base: Fact[], fixed: Fact[]): (t: Timeout) => "free" | "flag" | undefined {
  const fresh = extra(fixed, base);
  const gone = extra(base, fixed);
  const count = (list: Fact[], owner: string): number => list.filter((w) => w.owner === owner).length;
  const spare = new Map(fresh.map((w) => [w.owner, count(fixed, w.owner) - count(base, w.owner)]));
  return (t) => {
    const left = spare.get(t.owner) ?? 0;
    if (left <= 0 || !fresh.some((w) => w.key === t.wait)) return undefined;
    spare.set(t.owner, left - 1);
    return count(gone, t.owner) ? "flag" : "free";
  };
}

const evidenced = (e: Evidence, file: string, t: Timeout): boolean =>
  !!e.text?.trim() && e.timedOut && file === e.file && (t.hook || t.owner === e.name || t.owner.endsWith(` > ${e.name}`));

export function checkRules(git: Git, worktree: string, base: string, tree: string, evidence: Evidence): RulesResult {
  const violations: string[] = [];
  const flags: string[] = [];
  const unchecked: string[] = [];
  const found = changes(git, worktree, base, tree);
  const show = (rev: string, path: string): string => git(["-C", worktree, "show", `${rev}:${path}`]);
  const sleeps = { base: [] as (Fact & { file: string })[], fixed: [] as (Fact & { file: string })[] };
  const env = { base: [] as (Fact & { file: string })[], fixed: [] as (Fact & { file: string })[] };
  const line = (file: string, why: string, fact: { owner: string; text: string }): string =>
    `${file}: ${why} in ${fact.owner || "(top level)"}: ${fact.text}`.replace(/\s+/g, " ");
  const reject = (file: string, why: string, fact: { owner: string; text: string }): void => void violations.push(line(file, why, fact));
  const flag = (file: string, why: string, fact: { owner: string; text: string }): void => void flags.push(line(file, why, fact));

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
    for (const [a, by] of replacements(changedAsserts(was.asserts, is.asserts)))
      if (by) flag(to, "assertion removed or changed", { owner: a.owner, text: `${a.text} -> ${by.text}` });
      else reject(to, "assertion removed or changed", a);
    for (const r of extra(is.returns, was.returns)) reject(to, "early return added", r);
    for (const s of extra(is.shadows, was.shadows)) flag(to, "new variable shadows one of an enclosing scope", s);
    // A wait that was added may set its own limit; one that was there before may not raise it, rewritten or not.
    const allowed = waitAllowance(was.waits, is.waits);
    for (const t of raised(was.timeouts, is.timeouts)) {
      const free = t.wait ? allowed(t) : undefined;
      if (free === "flag") flag(to, "timeout set on a wait that may be a rewritten one", t);
      if (free) continue;
      if (evidenced(evidence, to, t)) flag(to, "timeout raised", { owner: t.owner, text: `${t.text} (evidence: ${evidence.text!.trim()})` });
      else reject(to, "timeout raised (needs --timeout-evidence and an observed timeout, on the flaky test or its file's hooks)", t);
    }
    const at = (list: Fact[], file: string) => list.map((f) => ({ ...f, file }));
    sleeps.base.push(...at(was.sleeps, from));
    sleeps.fixed.push(...at(is.sleeps, to));
    env.base.push(...at(was.env, from));
    env.fixed.push(...at(is.env, to));
  }
  for (const s of extra(sleeps.fixed, sleeps.base)) flag(s.file, "sleep added", s);
  for (const e of extra(env.fixed, env.base)) reject(e.file, "environment check added", e);
  return { violations, flags, changed: found.map((c) => c.to), unchecked };
}
