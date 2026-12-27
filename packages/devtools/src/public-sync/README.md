# public-sync: moving changes between the private and public repos

Private-side tooling: this folder is listed in `public-export.exclude`, so it is not part of the public export.

The private repo keeps full history and its working branch. The public repo has a fresh single-commit history and takes outside PRs. Its remote is never hardcoded: pass it yourself or set `WOLFPACK_PUBLIC_REMOTE`. `packages/devtools/src/public-sync/public-sync.mjs` moves changes across; it is local only and never pushes (`--help` lists the options).

1. A public PR is checked by the fork-safe CI and merged on the public default branch.
2. Fetch it: `git fetch <public-remote> pull/<n>/head:public-pr-<n>` (or the merge commit).
3. `node packages/devtools/src/public-sync/public-sync.mjs import public-pr-<n> --pr <n>` cuts `public-pr/pr-<n>` from `--base <branch>` (or `WOLFPACK_PRIVATE_BASE`; no default), applies the diff with `git apply --3way --index` and commits it with the original author and a `Public-PR: <n>` trailer. It refuses a change that touches a path in `public-export.exclude`.
4. Push that branch to the private repo and open a PR into your base branch. It ships with the next release.
5. After a release, fetch the public default branch into a local branch and run `node packages/devtools/src/public-sync/public-sync.mjs export <private-ref> --public-branch <that branch> --message "<msg>" --author-name <n> --author-email <e>` (both author and committer; `--use-git-identity` uses your git config instead) (`--initial` for the very first commit, `--dry-run` to list added, changed and removed files). It builds the tree of `public-export.exclude` at that ref without touching your working tree, runs the privacy denylist on exactly those files (refuses on a hit), and makes one commit on top of the public branch, with AI trailers (Co-authored-by, Signed-off-by, Generated-by naming Claude, Copilot, Codex, GPT, Gemini, Cursor and similar) removed. The commit message goes through the denylist too. It refuses a submodule entry, a public branch checked out in any worktree, and an existing `public-initial`. Files with a NUL byte in their first 8000 bytes count as binary and are skipped by the scan, the same rule as `check-private-terms.mjs`. An unchanged tree prints a notice and commits nothing.
6. A human pushes the printed command to the public repo.
