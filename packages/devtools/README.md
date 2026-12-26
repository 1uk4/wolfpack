# @wolfpack/devtools

The build tooling of this repo, not published: the test runner and queue, PR prepare/verify/post-merge, releases, preview slots, the dev stack and the sandbox. Repo commands in `.wolfpack/commands.yaml` run it through `wolfpack run`.

## Place in the layers

Top of `PACKAGE_LAYERS` (`scripts/check-imports.mjs`): it imports `cli` and `engine` and nothing imports it. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

Binary `wolfpack-dev` (`src/bin.ts`): `wolfpack-dev test|pr|release|preview|stack|sandbox`. `bin.ts` is the only file that calls `process.exit`.

## Topic folders

- `src/commands/`: one file per command (`pr`, `preview`, `release`, `sandbox`, `stack`).
- top-level files by area: `test-*` (runner, queue, cache, closure), `pr-*`, `release*`, `pm`, `errors`, `style`.

## Tests

`wolfpack run test -- run packages/devtools/src/<file>.test.ts`. `*.integration.test.ts` files use real git repos or processes. Always run tests through `wolfpack run test`, not vitest directly (see `packages/agents/standards/testing.md`).
