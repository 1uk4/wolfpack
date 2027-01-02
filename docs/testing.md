# Testing

The testing standard ships with Wolfpack: [`packages/agents/standards/testing.md`](../packages/agents/standards/testing.md). Edit it there, not here.

The agents loader always appends the `testing` standard to the profiles named `worker`, `planner` and `reviewer`, whichever directory they come from (shipped, wolf-level or project override), and never twice. An override does not need a `standards:` line for these. Other profiles opt in with `standards: <name>` in their frontmatter.

## The test runner (`wolfpack run test`)
Agents run tests with `wolfpack run test -- [run|related] [paths…] [-t <name>] [--no-cache]` (the entry in `.wolfpack/commands.yaml` that runs `packages/devtools`; build it with `pnpm --filter @wolfpack/devtools build`), never vitest directly. The owner approves `commands.yaml` once per device (the first `wolfpack run <name>` asks; a wolf never prompts, it exits 7 until then). `wolfpack` must be on PATH, and a version that has `run` (`wolfpack run --help` exits 0): otherwise nothing is rewritten. A direct `vitest`, `npx vitest`, `pnpm exec vitest`, `pnpm vitest` or `pnpm --filter @wolfpack/<pkg> test` in an agent shell is rewritten to it. A bare `pnpm test` / `npm test` is not (it runs the suite of the directory it is in). `pnpm --filter @wolfpack/console test` (and the npm workspace forms) is rewritten to `wolfpack run test -- run apps/console`, which an agent run refuses (see below). A direct `tsx --test` / `npx tsx --test` and shell loops over `*.test.*` files are blocked for workers. `wolfpack run pr -- prepare` runs its vitest step through it too (with its own CLI, not `wolfpack` from PATH).
- **Queue:** one runner per host. Runs wait for a free slot and print their place in line. `tests.slots` (default 2) is how many runs go at once; `tests.workersPerRun` (default 2) is the vitest worker count of each. Set both under `tests:` in `~/.wolfpack/config.yaml`; `WOLFPACK_TEST_SLOTS` and `WOLFPACK_TEST_WORKERS` override them. The queue lives in `~/.wolfpack/run/test-queue/`. A crashed runner's leftover vitest is stopped by the next run's sweep.
- **Memory limit:** each test file may use `tests.memoryPerFileMb` MB (default 2048; `WOLFPACK_TEST_MEMORY_MB` overrides), counting its process and every child of it. The runner samples every 200 ms, kills a file's processes over the limit, names the file and fails the run; such a failure is never remembered in the cache. The last sampled peak of each file is in `~/.cache/wolfpack/test-memory-peaks.json` (best effort: overlapping runs can lose each other's entries). The preload, `test-memory-hook-<hash>.cjs`, stays in the same directory, so a detached process that starts node later still finds it. Both node (console) and vitest run one process per file.
  - Linux reads `/proc` and counts resident plus swapped memory. macOS asks `ps`, which counts resident memory only, so compressed or swapped pages are missed and a runaway there is stopped late. After 5 failed samples in a row, the run says once that it has no limit. It also says so when test files ran but none was recorded (the vitest hook relies on tinypool's `process.js`). No systemd or cgroup is used.
  - It is a sampled limit, not a hard one: a file overshoots by what it allocates in 200 ms plus the time a sample takes (longer on a loaded machine), which for fast growth can be hundreds of MB or more; a shorter spike is not seen. Shared pages of a file's processes are counted once per process.
  - Not limited: the runner process that collects the results, a child that outlives its parent (it is no longer in the file's tree), a test that removes `NODE_OPTIONS` for a process that runs test files, and vitest's `threads` pools. With `isolate: false` or `singleFork` the limit holds per worker, and the message names the files it was last given.
- **Cache:** a passing run is stored in `~/.cache/wolfpack/test-results/` (14 days, 200 entries). The key covers the git state and uncommitted changes, the arguments, the lockfile, the built `packages/*/dist` the tests import, the node and vitest versions, the platform, a few env vars and the config files in `~/.wolfpack` (`config.yaml`, `devices.yaml`, `.env`). A hit prints `PASS (cached …)`. Failures are never cached. `--no-cache` skips both reading and writing.
- **Never cached:** tests that read other files in the real home directory (the list is `HOME_CONFIG_TESTS` in `packages/devtools/src/test-cache.ts`). A new test that reads the home directory belongs on that list.
- **Owner bypass:** only agent shells (`WOLFPACK_AGENT_RUN=1`, or a subagent) wait in the queue. Your own shell runs `wolfpack run test` straight away, still using the cache. `WOLFPACK_TEST_BYPASS=1` gives an agent shell the same treatment and also stops the rewrite of direct vitest runs.
- **Console tests:** paths under `apps/console/` run with the console's own `tsx --test` (resolved from `apps/console`, not PATH), in `apps/console` with `NODE_ENV=test`, through the same queue slots, cache, nice level and process group. Node's `--test-timeout=120000` limits each test file to 120 s: a test that hangs fails its file, and the runner prints its name. `--test-force-exit` ends a file with its last test, so timers its views left behind do not hold it up. Agents run named files only (`wolfpack run test -- run apps/console/src/<file>`); a whole-suite run (`apps/console` alone, or `related` with only console paths) is refused with exit 2 because CI runs the whole suite. Console and package paths in one command are refused (exit 2); run them separately. Never loop over files and never call `tsx --test` directly. Without the CLI, `bash apps/console/scripts/test.sh [files]` does the same job.
- **Exit codes:** 75 = waited 20 minutes in the queue without getting a slot (run it again); 124 = the run took longer than 20 minutes and was stopped; 2 = refused (whole console suite for an agent, or console and package paths mixed). Otherwise the test runner's own exit code.

## Live and eval tests
One mechanism: vitest projects in the root `vitest.config.ts`.
- `default` collects everything except `*.integration.test.*`, `*.live.test.*` and `*.eval.test.*`. It is the PR gate and must start no process: `vitest.setup.default.ts` makes `node:child_process` (spawn, exec, execFile, fork and the sync forms) and `worker_threads.Worker` throw `default-project tests may not start processes; rename this file to *.integration.test.ts`. `pnpm test` selects it; `wolfpack run test` selects it too, plus `slow` for `related` and when an `*.integration.*` file is named.
- `slow` collects only `*.integration.test.*`: tests that spawn processes (servers, git, CLIs, daemons) or take over ~15 s. `pnpm test:slow` runs it; CI runs it after merge, nightly and on release PRs. Rename rule: a test that hits the guard, or is very slow, is renamed with `git mv x.test.ts x.integration.test.ts`; fix references to the old name.
- `pnpm test:live` runs only `*.live.test.*` with `WOLFPACK_LIVE=1`: real Claude through the Claude Code login, so only on the owner's Mac. Today that is the one-turn subscription smoke test (`wolfd-subscription.live.test.ts`); without a login it fails with a message that says so.
- `pnpm test:eval` runs only `*.eval.test.*` (the KB tree-rules and llm-split evals, about a minute).
- Both run on the release PR only, never per task or per merge: `wolfpack run pr -- prepare` runs `test:live` before opening the PR (`--skip-live` omits it and the PR body says so), and CI runs `test:eval` as its own `eval` job. Live tests never run in GitHub CI (no secrets there).
- A test that costs money or needs a login is never gated by a `skipIf` of its own: name it `.live.` or `.eval.`. `scripts/vitest-projects.test.ts` fails if the default selection ever collects one.

## Sources
- Google Testing Blog: Change-Detector Tests Considered Harmful (2015);
  Test Behavior, Not Implementation (2013); Don't Overuse Mocks (2013);
  Flaky Tests at Google (2016).
- Kent Beck, Test Desiderata.
- Martin Fowler, The Practical Test Pyramid ("Avoid Test Duplication").
- Kent C. Dodds, Write tests. Not too many. Mostly integration.
- Anthropic, Claude Code best practices (failing test first; evidence over "all tests pass").
- METR, Recent Frontier Models Are Reward Hacking (2025).
- Informed by mattpocock/skills (tdd, codebase-design), MIT.

House rules (ours, not cited): when not to test; seams listed in the plan and the
reviewer seam check; red evidence; no "known failing"; no retries for flakes.

The git commit standard lives in [`packages/agents/standards/git.md`](../packages/agents/standards/git.md). The loader appends it to `worker` and `reviewer` (not the planner), after `testing`, unless the workspace's `standards.needs` rules it out: a folder workspace has no `status` or `history`, so it gets no git standard. The standard's text comes from the workspace's hub copy first ([architecture/instructions.md](architecture/instructions.md)).

## CI by event
Two workflows. `ci.yml` is the PR gate (target under 3 minutes); `after-merge.yml` is the slow stream. There is no serial `detect` job: every job runs `scripts/affected.mjs` itself (`.github/actions/affected`).
| Event | What runs |
|---|---|
| PR into `wolf/1uk4` or any non-`stable` branch (`ci.yml`) | `checks` (deps, privacy, oxlint, oxfmt, UI guard), `typecheck` (own job), `vitest --project default` on affected paths (3 shards), console tests if affected. No tracer, console-smoke, desktop runtime bundles or slow tests |
| Push to `wolf/1uk4` (`after-merge.yml`) | `vitest --project slow` on affected paths, tracer, console-smoke when affected; saves the setup caches |
| PR into `stable` | the `ci.yml` gate, plus `ci.yml` calls `after-merge.yml` as the `stable` job in full mode (everything, plus `eval`), so the required check `ci` enforces both |
| Push to `stable`, nightly (03:00 UTC), manual (`after-merge.yml`) | full mode: everything affected, tracer, console-smoke, `eval` |

The required check is `ci` (aggregate of the gate jobs and `stable`; skipped counts as passing). A failed push or nightly `after-merge.yml` run opens or comments on one issue labelled `ci-after-merge`; the next green run closes it. PR runs never open issues.

Setup caches (node_modules, tsc outputs) are restored only (`actions/cache/restore`); a push to `wolf/1uk4` saves them (`.github/actions/save-caches`). The pnpm store is not cached.

`pnpm test:live` runs only in `wolfpack run pr -- prepare`, on the Mac.

## CI time budgets
Each job's `timeout-minutes` is a budget, not a ceiling: ceil(2 x expected wall time), floor 3. `.github/ci-budgets.json` holds the numbers, nested by workflow (`ci`, `after-merge`); `scripts/ci-workflow.test.ts` fails if a job's `timeout-minutes` differs from it or a job is missing.

| workflow / job | budget (min) | basis |
|---|---|---|
| ci / checks | 3 | ~50 s expected |
| ci / typecheck | 3 | ~55 s expected |
| ci / vitest (per shard) | 5 | ~2.5 min expected |
| ci / console-tests (per shard, 5 shards) | 4 | 2.1 to 2.4 min measured per shard; the rule gives 5, kept at 4 on purpose |
| ci / ci | 5 | aggregate, small fixed value |
| after-merge / slow | 9 | old vitest p95 4.4 min, 2x |
| after-merge / console-smoke, tracer, eval | 6, 8, 4 | unchanged from the 2026-11-20 measurements (2 x p95) |
| after-merge / report | 3 | floor |

Console shards are dealt by position, not by time. That stays even only because the console tests run with `--test-force-exit`: a file ends with its last test. Without it a file also waits for every timer its views left behind (60 to 90 s), and one added file could move several of those into one shard.

The new gate numbers are estimates until real runs exist; rerun `node scripts/ci-budgets.mjs --since <date> --limit 80` on them and update the JSON and the workflows together.

## What makes CI rerun everything
Affected-only selection (`scripts/affected.mjs`) marks every workspace when a change touches one of these inputs (`ROOT_CONFIG`, checked by `scripts/affected.test.ts`):
- `pnpm-lock.yaml`, `pnpm-workspace.yaml`
- root `package.json` and `tsconfig*.json`
- `vitest.config` / `vitest.setup` files, `turbo.json`
- `.github/workflows/**`
- `scripts/affected.*` (the selector itself)
- `.oxlintrc.json`, `.oxfmtrc.json`, `knip.jsonc` (what the checks job enforces)
- an unknown, zero or unreachable base commit

Docs (`*.md`, `docs/**`, `LICENSE`) mark nothing, except markdown under `packages/agents/{agents,standards,prompts}/` (agent profiles, standards and prompts), which is prompt input and marks `@wolfpack/agents` and its dependents, and `packages/lint-rules/rules.md`, which `check:rules` compares with the rules. A `.mjs`, `.json` or `.test.ts` file directly in `scripts/` runs the checks and the scripts suite.

A workspace that reaches another at runtime without importing it (it spawns a built `hubd.mjs`, runs `hubd pair`, mints hub tokens against it) must say so in its own `package.json`: `"ci": { "affectedBy": ["@wolfpack/hubd"] }`. `affected.mjs` treats those names like declared dependencies, so a change in them marks the consumer and its tests. `@wolfpack/cli` and `@wolfpack/desktop` do this today; the 4a88a410 owner-device gate on hubd slipped past an affected-only run because they did not.
