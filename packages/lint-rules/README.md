# @wolfpack/lint-rules

The one home for rules about how code is **written**. Rules about what code **does** are tests.
[rules.md](rules.md) lists every rule, why it exists and where it runs; it is generated.

- `src/index.mjs`: the Oxlint plugin `wp`, loaded by `.oxlintrc.json`. `pnpm lint` runs it.
- `src/console/`: the console's UI and system rules.
- `src/boundaries/`: the rule `wp/boundaries` and its table of import bans.
- `src/test-code/`: the rules about tests themselves (`TEST_FILES` in `shared.mjs` says which files are tests).
- `src/safety/`: the rule `wp/reserved-text` and its table of words only a few files may write.
- `src/external.mjs`: index of the checks that are not Oxlint rules (`scripts/check-*.mjs`, check-ui, knip).
- `src/check-rules.mjs`: `pnpm check:rules`.
- `src/ratchet/` and `ratchet/<limit>.json`: the counted limits.

Plain `.mjs`, no build, and linting needs no dependencies: a fresh checkout can lint.

## Ban an import: add a table entry

Add to `src/boundaries/table.mjs`, then `pnpm check:rules --write`.

| Key | Meaning |
|---|---|
| `id`, `enforces`, `why` | name and documentation; `why` is printed with the error |
| `replaced` | the test or script this entry took over, if any |
| `files` | globs (`**`, `*`, `{a,b}`, repo relative) of the files the ban applies to |
| `except` | kinds of files it does not apply to, such as test code |
| `deny` | matchers, one is enough: `{ specifier: /regex/ }` (as written), `{ path: "repo/dir" }` (where a relative, `@/` or package import leads), `{ builtin: "node" }`, `{ imported: { path, name } }`, `{ layers: { root, allowed } }` |
| `computed: true` (in `deny`) | an `import()` or `require()` whose module name is not written out |
| `runtimeOnly` | `true`: imports the compiler erases are fine (`import type`, `export type`, braces where every name is `type`, `typeof import()`, JSDoc) |
| `allow` | `{ path, reason }`: single exceptions; a reason is required. `wp/no-own-mock` adds `module`, and then only that mock is excepted |
| `examples` | `good` and `bad` lists of `{ file, code }`, linted by `check:rules` |

- `imported` bans one export of `path`: named in braces (also as a type, or renamed), and every way of taking the whole module (`import * as`, `export *`, `import()`, `require()`), which would reach it.
- `layers` is for folders below `root`: `allowed` maps each layer folder to the layers it may import; its own is always fine. Paths are resolved. Files in other folders, and directly in `root`, are not checked, and may be imported.

All import forms are checked: `import`, `import type`, `export from`, `export *`, `import()`, `typeof import()`, `require()` (also `x.require()`), and `{import()}` types and `@import` in JSDoc.
Do not use `no-restricted-imports`: overlapping overrides replace each other, so a ban can switch off silently.

## Reserve a name or route: add a table entry

Add to `src/safety/reserved-text-table.mjs`, then `pnpm check:rules --write`. Keys as above, with `pattern` (a regex without `g`) instead of `deny` and `runtimeOnly`; `members: true` also matches `object.property` as one text.
The pattern is matched against identifiers and string, template, regex and JSX text, one of these at a time; comments are not read.
To ban importing something, use the import table instead.

## Add a rule

One file per rule in a topic folder (`src/<topic>/<rule>.mjs`), default-exporting an Oxlint rule (`meta` with `messages`, `create`) plus `runs` and `doc`.
Register it in `src/index.mjs`, set `"wp/<rule>": "error"` in `.oxlintrc.json`, run `pnpm check:rules --write`.

```js
import { inScope, repoPathOf } from "../scope.mjs";

const doc = {
  enforces: "…",
  why: "…",
  files: ["packages/**"], // optional: default is every file
  except: ["**/*.test.ts"], // optional
  allow: [{ path: "packages/a/src/old.ts", reason: "…" }], // optional
  examples: { good: [{ file: "packages/a/src/x.ts", code: "…" }], bad: [{ file: "packages/a/src/x.ts", code: "…" }] },
};
const covers = inScope(doc);

export default {
  meta: { type: "problem", schema: [], messages: { found: "What is wrong and what to do instead." } },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename))) return {};
    return { DebuggerStatement: (node) => context.report({ node, messageId: "found" }) };
  },
};
```

- **Scope:** the rule limits itself with `inScope(doc)`, not with `.oxlintrc.json` overrides. `check:rules` checks the globs and allow reasons, and the canary uses the same scope. If `create` narrows the scope further, only the examples guard that.
- **Level:** `"error"` for the whole repo, with no override, ignore pattern or flag that lowers it in scope.
- **Messages:** say what is not allowed and what to do instead; they are all a reader sees.
- **Examples:** they are the rule's tests; it needs no test file. Each is linted alone in an empty workspace at its `file` path. A good one must draw no report from this rule, a bad one exactly one.
- **Imports:** `targetOf(spec, file)` in `src/scope.mjs` gives the repo path of a relative, `@/` or workspace package import.

## Coverage canary

`check:rules` runs the root `lint` script once with `WP_COVERAGE_CANARY=1`: every wp rule then reports each file it visits.
It fails for a tracked file in a rule's scope with no error for that rule, whatever caused it (ignore file, config, nested config, flag).
Oxlint always skips minified files (`*.min.js`), so a tracked one in scope fails too: keep it out with `except`. The counted limits have no exception for them.

## Counted limits that only shrink

What makes a comment worth keeping: [`comments.md`](../agents/standards/comments.md).

`ratchet/<limit>.json` holds one total per package under `totals`. A package is a workspace package from `pnpm-workspace.yaml`; source outside them counts for its top-level folder (`.` at the root).

| Limit | Counted |
|---|---|
| `comments` | every comment line with text, one-line and trailing comments included |
| `lint-disables` | every `oxlint-disable` and `eslint-disable` comment, whatever it names. `wp/` rules may not be disabled at all. |
| `bare-matchers` | every `.toThrow()` / `.toThrowError()` without an argument or with `undefined` (not after `.not`), `.toBeTruthy()` and `.toBeFalsy()`: they pass for any error or value. In a raise, `lines` is the number of matchers. |

- Not counted as comment lines: lines holding only delimiters, shebangs, tool directive lines (lint, type checker, formatter, coverage, bundler, test environment; `global` only as `/* global … */`), before the first code the licence tag and generated-marker lines and the paragraphs of standard licence texts, and `/** … */` comments in `packages/protocol/src` (not its tests, `testing` or `__fixtures__`).
- **Rule:** `pnpm check:rules` fails a package when the files a change touches add more than they remove there. The base versions are counted by the same parser. Moving within a package is free; moving to another one needs a raise there.
- **Raise:** by hand. Add `{ "package": "packages/x", "lines": 2, "reason": "work-<domain>-<id>: …" }` to `raises`. This entry is what allows the lines, in that change only, and no more than the sum of the package's entries grew: editing an old one grants only the difference.
  Put the package's number up too; it may lag after a merge. A number raised without an entry for it fails.
  The reason names its work item, and two raises must differ: git merges identical ones into one. If two branches both added a raise, keep both entries when resolving the conflict.
- **Lower:** a stored number above the total is only a note. `pnpm check:rules --update` lowers it and never raises one. A total above the stored number that the change did not cause is a note too, so merged branches don't turn each other red.
- **Base:** for a pull request's merge commit its first parent, else the merge base with what CI's event names. Locally it is the merge base with `origin/<homeBranch>` (from `workspace.yaml`), else with `origin/HEAD`. Failures name it. In CI an unreadable base is an error; events without one (manual, scheduled, first push of a branch) and local runs only say so. A local base can be stale or absent, so CI's run decides, not a local pass.
- The change that first adds a count file is not compared. Counts come from the canary run; a source file that the lint script does not reach or cannot parse is an error.
- **Renamed package:** its old total goes with it if git sees all its moved files go to one package and nothing is left of it. Otherwise it needs a raise. Locally, git sees a rename only once it is staged.
- **New limit:** add it to `src/ratchet/count.mjs` and `LIMITS`, then `pnpm check:rules --create <limit>`, which refuses a file that exists here, at `HEAD` or at the base.

## Prove a change touched only comments

`pnpm check:comments-only [base] [-- files…]` compares the syntax of every changed or untracked file with `base` (default `HEAD`), by the TypeScript parser; layout does not count.
Anything else, including a changed tool directive or licence header, is printed and exits 1; an unparsable file or unknown base exits 2.

## Add a check that is not a lint rule

Write `scripts/check-<name>.mjs`, add `check:<name>` to the root `package.json` and a step to the `checks` job in `.github/workflows/ci.yml`.
Give it an entry in `src/external.mjs` (every `scripts/check-*.mjs` must have one), then run `pnpm check:rules --write`.

## No disable comments

`check:rules` fails on a comment that disables a `wp/` rule, including one that names no rule at all.
Use `allow` with a reason instead.

Oxlint's JS plugins are alpha, so the root `package.json` pins `oxlint` exactly; `check:rules` shows whether an upgrade broke a rule.
