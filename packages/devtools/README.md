# @wolfpack/devtools

The build tooling of this repo, not published: the test runner and queue, PR prepare/verify/post-merge, releases, preview slots, the dev stack and the sandbox. Repo commands in `.wolfpack/commands.yaml` run it through `wolfpack run`.

## Place in the layers

Top of `PACKAGE_LAYERS` (`scripts/check-imports.mjs`): it imports `cli` and `engine` and nothing imports it. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

Binary `wolfpack-dev` (`src/bin.ts`): `wolfpack-dev test|pr|release|preview|stack|sandbox|ci`. `ci flake scan` logs tests that failed in re-run CI runs; `ci flake next` picks the one to fix, `ci flake start <id>` gives it a built worktree and records the run, `ci flake repro <id>` measures how often it fails (with `--delay`, the delay first, reusing earlier plain and load results; `prove` requires the delayed line to run in every pass), `ci flake prove <id>` proves a fix, `ci flake finish <id> --outcome fixed|failed|parked` logs the attempt and removes the worktree and branch (exit codes: `src/ci/exit.ts`) (`src/ci/flake/`, run as `node packages/devtools/dist/bin.js ci flake …`). `ci check` (`node packages/devtools/dist/bin.js ci check`, `src/ci/check.ts`) runs the steps of CI's `checks` and `typecheck` jobs, read from `ci.yml`, before a push; no vitest, no test slot. `bin.ts` is the only file that calls `process.exit`.

## Topic folders

- `src/commands/`: one file per command (`pr`, `preview`, `release`, `sandbox`, `stack`, `ci`).
- `src/ci/`: the `ci` command's code, `check.ts` for the pre-push checks, `flake/` for flaky tests.
- top-level files by area: `test-*` (runner, queue, cache, closure), `pr-*`, `release*`, `pm`, `errors`, `style`.

## Tests

`wolfpack run test -- run packages/devtools/src/<file>.test.ts`. `*.integration.test.ts` files use real git repos or processes. Always run tests through `wolfpack run test`, not vitest directly (see `packages/agents/standards/testing.md`).
