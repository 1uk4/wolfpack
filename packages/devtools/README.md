# @wolfpack/devtools

The build tooling of this repo, not published: the test runner and queue, PR prepare/verify/post-merge, releases, preview slots, the dev stack and the sandbox. Repo commands in `.wolfpack/commands.yaml` run it through `wolfpack run`.

## Place in the layers

Top of `PACKAGE_LAYERS` (`scripts/check-imports.mjs`): it imports packages below it (`cli`, `engine`, and for the writing eval `agents`, `kb-core`, `memory`, `usage`) and nothing imports it. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

Binary `wolfpack-dev` (`src/bin.ts`): `wolfpack-dev test|pr|release|preview|stack|sandbox|ci`. `ci flake scan` logs tests that failed in re-run CI runs; `ci flake next` picks the one to fix, `ci flake start <id>` gives it a built worktree and records the run, `ci flake repro <id>` measures how often it fails (with `--delay`, the delay first, reusing earlier plain and load results; `prove` requires the delayed line to run in every pass), `ci flake prove <id>` proves a fix, `ci flake finish <id> --outcome fixed|failed|parked` logs the attempt and removes the worktree and branch (exit codes: `src/ci/exit.ts`) (`src/ci/flake/`, run as `node packages/devtools/dist/bin.js ci flake …`). `ci check` (`node packages/devtools/dist/bin.js ci check`, `src/ci/check.ts`) runs the steps of CI's `checks` and `typecheck` jobs, read from `ci.yml`, before a push; no vitest, no test slot. `bin.ts` is the only file that calls `process.exit`.

## Topic folders

- `src/commands/`: one file per command (`pr`, `preview`, `release`, `sandbox`, `stack`, `ci`).
- `src/ci/`: the `ci` command's code, `check.ts` for the pre-push checks, `flake/` for flaky tests.
- `src/writing-eval/`: before/after check of the memory, KB and main-wolf prompts. Paid model calls, run by hand: `node packages/devtools/dist/writing-eval/run.js run|check|compare` (usage in `run.ts`). Real inputs and outputs stay outside the repo.
- top-level files by area: `test-*` (runner, queue, cache, closure), `pr-*`, `release*`, `pm`, `errors`, `style`.

## Debug stack (Linux)

`node packages/devtools/src/debug/run.mjs [check|serve]` starts a real hub, one wolf with a scripted model and no route out, and the static console, in temp folders on free ports, with an empty environment and HOME. `check` (default) sends a scripted message through headless Chromium (`CHROME_PATH`, else `/usr/bin/chromium`) and fails unless its message id header reached the wolf; `serve` prints a pairing link. It builds first: the console export is kept in `node_modules/.cache/wolfpack-debug-console` and rebuilt only when console code changes (the build needs about 3.4 GB on the whole machine, the running stack about 0.8 GB). Flags: `--words`, `--tokens-per-second` (slow replies), `--messages`, `--recording off`. Needs `bwrap`, `unshare`, `ip`, `setpriv`.

`check` can also run under hard conditions, one file each in `src/debug/conditions/`: `--slow-hub <ms>` (what the hub sends the console and the wolf is held), `--lost-hub <ms>` (the hub stops while the first reply streams, then starts again), `--slow-network <ms>[:<kbps>]` (browser to stack proxy), `--slow-cpu <2-6>` (the console's renderer thread only), `--background-window` (emulated visibility), `--long-reply <words>` (use a high `--tokens-per-second`), and on the thread stream `--drop-events <n|type,…>`, `--repeat-events <n>`, `--reorder-events <n>`, `--cut-stream <n>`, `--stall-stream <n>[:pings]` (silent after n events and held open; `:pings` still lets the hub's pings through; when the hub ends the stream it hides that close and writes its own pings, which no hub does, so a failure with it is not by itself a product bug). `--wait <seconds>` (default 8) is how long the page stays open after the wolf finishes while a condition has kept the reply from being shown in full. A condition is in the run header only when its effect was seen, otherwise the output says why. Only this stack can have them: it makes its own hub and takes no address of another, and the preview code imports none of them. `serve` refuses them.

## Tests

`wolfpack run test -- run packages/devtools/src/<file>.test.ts`. `*.integration.test.ts` files use real git repos or processes. Always run tests through `wolfpack run test`, not vitest directly (see `packages/agents/standards/testing.md`).
