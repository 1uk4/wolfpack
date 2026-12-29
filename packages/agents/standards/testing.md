# Testing standard

Applies to every test in this repo, and above all to tests written by agents.
Goal: few tests, each of which fails when behaviour breaks and stays green when it doesn't.
Leanness comes from these rules (seams, one test per behaviour, no duplicates, replace don't layer), not from a numeric budget.

Agents always run tests through `wolfpack run test`; direct vitest or `pnpm test` is refused for agent shells.
A test that reads repo files via fs (including guard and hygiene scans not yet turned into lint rules) carries a line `// wolfpack-test: no-cache`, so a cached pass is never reused for it.

## 1. Decide whether to test at all
- A rule about how code is written is never a new test, nor a new case in a test that
  scans source files. In this repo, make it a type, a lint rule or a repo check
  (`packages/agents/standards/code-layout.md`, "Where a rule goes").
- Test a change only when there is an independent source of truth to check it
  against: a spec, a worked example, a known-good literal, a contract another
  component depends on.
- No test needed (the planner writes "no test" plus the reason, the reviewer accepts it):
  - config, wiring, glue, type-only code, re-exports, straight pass-through/delegation.
    A test there can only restate the code. Cover it through the seam that uses it,
    or let the typecheck cover it.
  - prompt and agent-profile text (agent .md files, standards).
  - UI styling and layout: verify by loading the page.
  - docs.
  - spikes and prototypes that are not merged to stable.
- Deletion test: if deleting a module would make its complexity disappear, it is a
  pass-through and doesn't earn its own tests.

## 2. Test at agreed seams
- A seam is a public boundary where behaviour is observed without reaching inside:
  an exported function, an HTTP route, a CLI command, a rendered page.
- The plan lists the seams for the task. Each seam has one line: what it catches,
  and what it misses.
- Tests go only at listed seams. A new seam goes back to the planner or owner first.
- Never import internals or private helpers to test them. If you need to test past
  the interface, the module is the wrong shape: say so, don't work around it.
- Put each test at the lowest listed seam that can catch the bug. Don't repeat it
  at a higher layer.

## 3. Write tests that can fail
1. Expected values are literals or come from the spec or a worked example. Never
   compute them with the same logic or constants as the code under test.
2. Don't assert that a constant equals itself or that exported strings are what they are.
3. Mock only at system boundaries: network and external APIs, the clock, randomness,
   sometimes the filesystem. Prefer an in-memory stand-in or a real temp dir for
   things we own. Never mock our own modules.
4. Don't assert on a stub's return value that the same test configured.
5. Don't assert on incidental details: non-contract URLs and paths, call counts or
   order of internal calls, log text, CSS class names, private state, whole-object dumps.
6. Verify through the interface, not a side channel (read it back via the API, not
   by opening the file or database it wrote to).
7. A bare truthy check (`toBeTruthy`, `assert.ok(x)`) is not an assertion of
   behaviour. Assert the value that matters.

## 4. One test per behaviour, no duplicates
- One test per behaviour, named by the behaviour ("rejects an expired token"),
  not by the function. Several asserts are fine if they describe one behaviour.
- No parameterised copies that walk the same branch.
- Before adding a test, grep for existing tests of the behaviour (function, route,
  error text). Extend the existing test instead of adding a new file.
- Every new test names the behaviour it protects that no existing test already
  covers. If you can't, extend an existing test or add none.
- Replace, don't layer: when a seam test covers a module, delete the older shallow
  tests that only re-prove it.

## 5. The loop
- Vertical slices: one test, watch it fail for the right reason, write just enough
  code to pass, then the next behaviour. No batch of tests written up front.
- A bug fix starts with a test that reproduces it and fails.
- Refactoring is not part of the loop; it happens at review.
- Browser, end-to-end and live tests come after the behaviour works at a seam.

## 6. Never game a test
- Never edit a test just to make it pass. When a test fails, decide which is wrong:
  the code or the test. Change a test only when the required behaviour changed, and
  say so in the commit message.
- Never skip, loosen (weaker matcher, deleted assert), special-case or delete a test
  to get green. Never add test detection to production code.
- No test is "known failing". A red test is fixed, or removed with owner approval,
  the same day.

## 7. Determinism, live tests, flakes
- Tests don't depend on real time, randomness, network or run order.
- Live tests (real Claude, network) are named `*.live.test.*`; slow evals `*.eval.test.*`.
  Neither is in the default suite, and `wolfpack run test` never collects them. Do not run
  them or add ad hoc skips: the release PR runs them (`pnpm test:live` on the owner's
  Mac, `pnpm test:eval` in CI).
- Default-project tests may run read-only git (`execFileSync`/`spawnSync` of `git` with `ls-files`, `rev-parse`, `status`, `log`, `show` or `diff`); anything else that starts a process is an `*.integration.test.ts`.
- A flaky test is a bug: fix it, or quarantine it with an owner and a date. Don't
  add retries to hide it.
- Reproducing a flake under load: never leave a detached load generator (`node -e 'for(;;){}' &`, `yes > /dev/null &`).
  Start it as a child of the run it loads, with a hard timeout (e.g. `timeout 300 node -e …`), and kill it in
  `finally`/`afterAll` or a shell `trap … EXIT`. Before reporting, check that none are left (`pgrep -fl 'for(;;)'`).
  Prefer injecting a delay at the suspected race over machine-wide load.

## 8. Suite stages
| Stage | What runs | Who runs it |
|---|---|---|
| Task branch | `wolfpack run test -- related <changed files>` plus typecheck | the worker |
| Merge into `wolf/<wolf>` | full default suite of every affected package; red blocks the merge (planned) | the auto-merge |
| Push to the home branch and main-channel publish | no full local run before the push: CI runs the full suite on the push, and nothing is published (`wolfpack run release -- publish`) until CI is green. Locally only the privacy check (`node scripts/check-private-terms.mjs` with the repo denylist) and the browser check of visible console changes (verify-ui.md) | the home thread, then CI |
| PR into `stable` | what `wolfpack run pr -- prepare` runs (build, typecheck and the affected packages' tests; everything with `--full`) plus CI (the `ci` check); prepare also runs `pnpm test:live` (unless `--skip-live`) and CI runs `pnpm test:eval` | the agent (prepare) and CI |

## How to verify your work
1. On a task branch, run `wolfpack run test -- related <changed files>` while working, and again with typecheck
   at the end. Run tests only with `wolfpack run test` (`wolfpack run test -- run <paths>`, `-t <name>`), never vitest directly:
   it queues behind other runs on this host, caps CPU, and reuses a pass for unchanged files.
   Run related tests by default (`wolfpack run test -- related <changed files>`, or `wolfpack run test -- run <named files>`). A whole-package or whole-tree run happens once, just before a push or the report, never while iterating.
   Don't pass `--no-cache` unless you suspect the cache is stale, and then say why in the report.
   The cache key is the content of the selected test files, their imports and the config, so an edit elsewhere does not miss. A failure is remembered too: rerunning with nothing changed prints "Same failure; …" and the stored summary without running. Fix something, or pass `--rerun` (also automatic after 30 minutes, `tests.failureTtlMinutes`); never rerun a failing test hoping it passes.
   Package scripts are direct runs too: never `pnpm test`, `pnpm -r test`, `npm test` or a bare `turbo run test`; they bypass the queue and start a whole suite.
   Typecheck while iterating with a filtered turbo run of the packages you touched (`node scripts/turbo.mjs run typecheck --filter=<pkg>`); a fresh worktree has no turbo cache, so the full run is slow. Run the full `pnpm typecheck` (turbo: parallel, cached, builds dependencies first) once, before the report. Build only what you touched (`node scripts/turbo.mjs run build --filter=<pkg>`); `pnpm build:packages` once when you need them all. Don't loop `tsc` or `pnpm -r build` package by package.
   A test that starts real processes (servers, daemons, a hub/workerd/wolfd stack) stops them in `afterEach`, or at the end of that test, never only in `afterAll`: one live stack at a time, and none left behind when the test ends.
   `pnpm typecheck` is the local equivalent of the CI and `wolfpack run pr -- prepare` typecheck (`tsc --build` over the affected projects).
   Console tests (`apps/console`, `tsx --test`) run only through `wolfpack run test -- run apps/console/src/<file>` or `wolfpack run test -- related apps/console/<source files>` (the console tests that import them, in one run; past `tests.relatedWarnAt`, default 40, the count is printed and they still run). Name files, one command per file group, 120 s per file, sharing the same queue slots. Never loop over test files, never call `tsx --test` or `npx tsx --test` directly, and never run the whole console suite (CI does; `wolfpack run test -- run apps/console` is refused for agents).
   Exit 75 means the queue wait timed out: run it again later. Exit 124 means the run took too long and was stopped.
   The full suite of each affected package runs at merge into `wolf/<wolf>` (see Suite stages).
2. Red evidence: for each new test, show the failing run (test name and failure
   message) before the fix, then the green run. A test never seen red is a
   tautology candidate.
3. Check the real behaviour where tests can't: run the CLI, call the endpoint,
   load the page.
4. The final report lists the commands run with pass/fail counts, the red evidence,
   and every test changed or removed with the reason.
5. Say plainly what was NOT run (full suite, live, eval); the later stages in
   Suite stages run those.
