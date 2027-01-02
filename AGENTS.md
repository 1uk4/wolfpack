# Agent notes

Standards reach wolves through the workspace instructions and standards lookup (hub copy first; see `docs/architecture/instructions.md`); the files named here are the shipped defaults.
All tests in this repo follow the testing standard in `packages/agents/standards/testing.md`.
Fixing a flaky test from CI follows `packages/agents/standards/flaky-tests.md`.
All commits follow the git standard in `packages/agents/standards/git.md`.
All UI changes are checked in a browser before reporting done, per this repo's UI standard in `.pi/standards/verify-ui.md`.
The thread with a browser does the check (subagents have none); its report carries the slot URL and the `wolfpack run preview -- slot pair <port>` line. Never touch port 3230.
Before console work is reported done or shipped, state each item in section 7 of `.pi/standards/verify-ui.md` as checked, or skipped with a reason.
Every visual change the owner judges is shown as before/after screenshots in a frame per `packages/agents/standards/ui-review-frame.md`.
All code layout (tests next to source, file size, topic folders, layers, exports, dead code) follows `packages/agents/standards/code-layout.md`.
Rules about how code is written are types, lint rules or repo checks, not tests: see `packages/lint-rules/README.md` to add one and `packages/lint-rules/rules.md` for the list.
Docs, PRs, commit messages and KB entries follow the writing standard in `packages/agents/standards/writing.md`.
All code comments follow `packages/agents/standards/comments.md`; `pnpm check:rules` limits comment lines per package.
All console UI follows the design guide in `packages/agents/standards/design.md`; add every new owner UI correction there.
All reading and investigating follows `packages/agents/standards/reading.md` (required for fast-tier agents); routine fast-tier worker briefs follow `packages/agents/standards/routine-brief.md`.
