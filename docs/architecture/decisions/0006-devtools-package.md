# 0006. Build tooling lives in the private devtools package

Status: accepted (F3-12, `work-wolfpack-hQIjpf6`; owner decision 2026-12-02). Deviates from 07-cli.md and verify/07.md, which delete the build verbs (stack, release, pr, sandbox, test, deploy and the like) from the product CLI, only in that the code survives outside it. 07 is frozen; this record wins.

## Context

verify/07.md lists 17 test files that pin verbs the product CLI drops. The code behind most of them is still needed to build, test and release the repo.

## Decision

- Build tooling moved to the private, unpublished `packages/devtools`. It runs through `.wolfpack/commands.yaml` (`wolfpack run <name>`, flags after `--`). The product CLI no longer has these verbs.
- The devtools tests (release-args, pr-prepare, pr-post-merge, sandbox-cmd, test-runner, test-queue, test-cache, stack) stay as devtools tests.
- `packages/cli/src/commands/kb.test.ts` stays: the legacy SSH `kb` passthrough still ships. It is deleted with that command in F8.
- F3-11 gate card: the hub has no approvals kind for run trust yet. A wolf's unapproved `wolfpack run` exits 7 (`gate_required`) and prints an instruction for the owner on stderr (approve it once by running the entry as the owner).

- The wolf gate is advisory. It keys on `WOLFPACK_AGENT_RUN=1`, and a process can clear its own environment, or write `wolfpack/trust.json` under the state dir (the agents' command guard already blocks shell redirects, `cp`, `mv`, `tee` and similar outside /dev/null and /tmp, but an interpreter can still write). Real enforcement needs the hub approvals kind for run trust (follow-up).

## Consequences

- The "17 files" line of verify/07 is met for the product CLI; fresh tests live in `packages/cli/src/cli/seam.test.ts` and the existing token, run and hub-service tests.
- When the hub gets an approvals kind for run trust, the gate raises a card instead of only printing.
