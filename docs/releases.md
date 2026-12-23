# Releases: the owner-merged PR flow

> **Optional and advanced.** You do not need this for the [quickstart](quickstart.md). It describes running or releasing Wolfpack on your own hosts.

Agents never merge a PR and never push `stable`. They open a PR that explains itself, and the owner merges it on GitHub. (`prepare` pushes only the `wolf/<wolf>` branch, without force.)

## The flow
1. **Task**: in a git-adapter workspace, a worker finishes a task on its `feat/...` branch (a folder workspace has no branches; its tasks end with `task_done` and no merge) (see the [git standard](../packages/agents/standards/git.md)).
2. **Auto-merge** into `wolf/<wolf>` when the task is done. This is the integration branch.
3. **`wolfpack run pr -- prepare`**, run from the `wolf/<wolf>` worktree. It checks that the tree is clean and `gh` is authenticated, looks up an open PR for the branch, merges `origin/stable` into the wolf branch (a merge commit, aborted on conflict), builds and tests it, then pushes the wolf branch (no force) and opens or updates the PR into `stable`.
4. **The owner merges** the PR on GitHub with a **merge commit**. The release keeps its history, so it is not squashed.
5. **`wolfpack run pr -- post-merge --apply`**: bookkeeping only.

`prepare --dry-run` and `post-merge` without `--apply` only print what would happen; use them first when unsure.

### `wolfpack run pr -- prepare [--full] [--skip-live] [--dry-run] [--base stable]`
- Title: `Release <wolf> <date>: N features`. Features come from the work item IDs in the commit subjects (`origin/stable..HEAD`); commits with no readable ID go under **Other commits**.
- Body, in order: the **Decide** header (what merging does, per-feature risk, rollback, per-feature manual checks, a warning for work items that could not be read), **Tests and CI** totals, one section per feature (diagram, before/after screenshots linked from `docs/pr-assets/<id>/` (**commit the screenshots**: only tracked files are linked; an untracked or ignored image is not shown), the full feature document), then Other commits.
- Without `--full` it tests the affected packages; `--full` runs everything. It then runs `pnpm run test:live` (real Claude through your login, so run it on your Mac). `--skip-live` omits that, and the PR body's live/eval line says it was skipped.
- `--base` exists only to be explicit: `stable` is the only value accepted, anything else is refused.
- Refuses before changing anything on a dirty tree (the console's generated `apps/console/next-env.d.ts` does not count), a branch that is not `wolf/*`, no `gh` login, a missing Work API config, a base other than `stable`, a failed or unreadable lookup of the existing PR, a failed ancestor check against `origin/stable` (anything other than "not an ancestor"), nothing to release, or a failing build or test.
- It never calls `gh pr merge` and never pushes `stable`.

### `wolfpack run pr -- post-merge [--dry-run] [--apply]`
- Without `--apply` it fetches `refs/remotes/origin/stable` and prints the plan; nothing else changes. `--dry-run` does not fetch.
- **It moves only `stable` and the current wolf's branch.** The current wolf is read from the worktree you run it in (real path of `git rev-parse --show-toplevel`, and the branch of its HEAD). Run from a `wolf/<name>` worktree, it fast-forwards `stable` and that worktree. Run from any other branch (for example a `feat/*` worktree) or a detached HEAD, it fast-forwards only `stable` and says the wolf branch was not touched. Other wolves' `wolf/*` branches are never moved. There is no `--wolf` flag.
- Fast-forwards use `git merge --ff-only origin/stable` in the worktree (found with `git worktree list`). A dirty worktree is skipped; one that has diverged is skipped; one that is ahead of `origin/stable` is left as it is. It builds only the worktrees it moved.
- **Strict dirty rule:** untracked files count as dirty, because removing a worktree must never lose them. Only the generated `apps/console/next-env.d.ts` is ignored. (`runtime:update` is looser: it ignores untracked files and checks only tracked changes.)
- **Cleanup needs proof that the branch was merged.** A `feat/*` branch is cleaned up only if its tip is in `origin/stable` and one of these holds: its reflog (`git reflog show --format=%gs`) has at least one `commit` entry (`commit`, `commit (merge)`, `commit (amend)`, `commit (initial)`), or (when there is no reflog) its tip is a non-first parent of a merge commit reachable from `origin/stable`. A branch whose tip equals the tip of `stable`, `origin/stable` or any `wolf/*` branch, or whose reflog shows only movement (fast-forward, reset, merge) and no commit, is left alone with "can't prove it was merged; left alone". Branches not in `origin/stable` are never touched. **Removing a worktree also deletes its ignored files** (a local `.env`, notes, scratch): move anything you want to keep out of a `feat/*` worktree before you run `post-merge --apply`. Dirty worktrees are kept, but ignored files do not make a worktree dirty.
- Cleaning up a proven branch (the keep checks for the current worktree, the main checkout and the current HEAD's branch run first, so nothing is archived for a branch that is kept): create `refs/archive/<branch>` at the tip (never overwriting one that points elsewhere; then the branch and its worktree are kept), remove its worktree if clean (never the current worktree, a worktree whose branch is the current HEAD's branch, or the main checkout; paths are compared by real path), delete the branch with `git branch -d`.
- The build is `pnpm install --frozen-lockfile --prefer-offline` then `node scripts/turbo.mjs run build` in each worktree that moved (a checkout without `pnpm-lock.yaml`, or without pnpm, keeps `npx turbo run build`): the same commands as `runtime:update`. (The root `pnpm run build` is plain `tsc --build`, which is not what the runtime uses.)
- It never merges a PR, pushes or rebases.
- `pnpm runtime:update` then follows `origin/stable` for the live stack (fetch, fast-forward, build, refresh extensions); it no longer merges or pushes. **It needs to reach `origin`**: offline, only `pnpm runtime:update --dry-run` works (it does not fetch). `post-merge` also fetches, so offline only `--dry-run` works there too.
- `runtime:update` stamps each component's `VERSION` (`scripts/release-version.mjs --stamp-runtime`) from the newest `<component>/vX.Y.Z` tag reachable from the checkout. A working branch (e.g. `wolf/<wolf>`) only sees tags merged back into it, so until stable is merged back the console sidebar shows "update available". That is correct: the Mac really is behind stable. Merge stable back and re-run `runtime:update` to clear it.
- **Tag-set deploy:** `deploy/release/deploy-set.sh <X.Y.Z> [--wolf <name>]...` runs `deploy-release.sh` per component in the order hubd, workerd, wolfd, console. The hub probe is `GET /healthz` returning 200 (the old probe expected 401 from `/v1/wolves`). A failed probe swaps that component's `current` back to `previous`, restarts it and stops (exit 3; exit 4 when a wolfd probe fails). Old hubd releases also serve `/healthz`, so rollback through the script works. Runbook: `deploy/hubd/RUNBOOK.md`.
- **Automatic updates (opt-in, UNVERIFIED on hosts):** each host polls the stable manifest and updates itself. my-hub uses a systemd timer and `scripts/auto-update.mjs`, which verifies the asset against GitHub's digest, runs `deploy-release.sh --sha256 <that digest>` and health-checks. The Mac uses launchd and `scripts/auto-update-mac.mjs`, which runs `runtime:update`, then `stack restart`, then health-checks. A failure is recorded and left as it is, and the same version is never retried by itself, not even after a pause and resume. Status: the hub's `GET /v1/updates` (one row per machine; workerd reports the host updater's state from `status.json`, `packages/workerd/src/services/host-update.ts`) and `pnpm stack status` (Mac). Setup and the kill switch: `deploy/auto-update/RUNBOOK.md`.

## The `main` testing channel (work-wolfpack-pr6t1Y9)
A second channel for trying work before it reaches `stable`. Tags are `<component>/vX.Y.Z-main.N` (GitHub prereleases); stable ignores them.
- **Publish:** `wolfpack run release -- publish [--ref wolf/1uk4]` runs the `release-main.yml` workflow (workflow_dispatch). It tags, builds and uploads the prerelease assets, and publishes `main.json` to the `main-manifest` release (next to `stable.json` on `stable-manifest`). `main.json` also carries `channel`, `ref` and `sha`.
- **Subscribe:** each host has `{schema:1, channel: stable|main, mode: off|button|auto}`. my-hub: `/var/lib/wolfpack-subscription/subscription.json` (its own root:workerd-wolves 0775 directory, file 0664, apart from the root-only updater state dir; `install-updater.sh` sets that owner); Mac: `~/.wolfpack/release-channel.json`. No file means stable + button (today's behaviour, with `WOLFPACK_AUTO_UPDATE=1` still the opt-in; a corrupt file is logged and treated as no file). With no file, the mode is `auto` if `WOLFPACK_AUTO_UPDATE=1` is in the updater's env (`/etc/wolfpack/auto-update.env`), else `button`. The old console server's `GET`/`PUT /api/health/subscription` is gone with that server; on my-hub, edit the file by hand (as root).
- **Pack panel:** one card per service (console, hubd, wolfd, workerd) with Update and Roll back; an auto switch and, under Advanced, the channel picker. Update and Retry go through the hub's machine command channel: `POST /v1/machines/:id/commands` with `update.apply` (alias `update.run`) and optional `{component, clearFailed}`; the machine's workerd starts the matching unit (`wolfpack-auto-update-{now,retry}[@<component>].service`, `packages/workerd/src/router/commands.ts`). The old console server route `POST /api/health/update` is gone.
- **Rules:** wolfd is never updated by a timer run (button only), including the no-settings-file `WOLFPACK_AUTO_UPDATE=1` path. A manual rollback holds the version rolled back from, so timer runs do not reinstall it; any manual Update (Update all, a card's button, `--now [--only]`) bypasses every hold, including one from a failed install, because the owner asked; a hold is cleared only by a successful install of that unit. The rollback unit records its hold after the swap (`ExecStartPost=-`): a refused rollback holds nothing, and a failed hold prints a WARNING to the journal but never fails the rollback. `WOLFPACK_SUBSCRIPTION_FILE` must keep its default, or be set identically for the updater and the console. `mode: off` blocks manual updates too. The stable planner skips commits already tagged `-main` (fine for merge commits). `wolfpack run release -- publish` dispatches `release-main.yml` from `--ref` (default `wolf/1uk4`), so it works before the workflow reaches stable; the workflow shares the `release-stable` concurrency group, so a second dispatch while one runs stays pending and a third replaces it. A failed health check does not switch channel back. The Mac checks out the exact `sha` of `main.json` (`runtime-update.mjs --sha`).

**`releaseVersion` (one tag set).** `scripts/release-components.json` may carry a top-level `releaseVersion` (now `0.2.0`). On the stable path, every component without a `<component>/v<releaseVersion>` tag is tagged at that version, changed or not, so the release is one set. It must be above each component's last stable tag, or the tagger fails. Once a component has that tag, merges go back to patch bumps of changed components (0.2.1, ...). Desktop is versioned separately (next patch, computed in `release-stable.yml`).

## Desktop feed and switch day (work-wolfpack-0OfXCfQ)
The installed Mac app updates from the rolling GitHub release `desktop-latest` (`latest-mac.yml` for stable, `main-mac.yml` for main), refreshed by `desktop.yml`. The app carries its own console, so a new console reaches it only through a desktop release. Publish it BEFORE switch day:
1. Merge the release PR into `stable`. `release-stable.yml` tags, then calls `desktop.yml`, which signs, notarises and publishes `desktop/vX.Y.Z` and refreshes `desktop-latest` (binaries first, `latest-mac.yml` last). It needs the `desktop-release` environment approved.
2. For a pre-check on the main channel: Actions > desktop > Run workflow, channel `main`, ref the branch to check (publishes a pre-release and refreshes `main-mac.yml`).
3. Check the `desktop` run is green and that `latest-mac.yml` on `desktop-latest` shows the new version. Then switch hubs.
Risk: once `desktop-latest` publishes, the installed Mac app updates itself to the new console, which expects the new hub. Publish it in the switch-day window (merge, desktop run, hub switch done) before relying on the Mac app. The old console stays reachable as the fallback.
Ordering: desktop-latest published and verified, then the switch. Agents never run these steps.
CI: the `release-smoke` job builds the wolfd linux-x64 bundle (Docker on the ubuntu runner), unpacks it, starts it without a hub and checks `/v1/wolves` and `/healthz`. It runs on every release run and on changes to `deploy/release/`, the release recipe directory, `scripts/*release*` or the harness.

## The `## Release notes` format
Put this in the feature document. `prepare` reads it to fill the Decide header; the notes also stay in the document.

```markdown
## Release notes
Risk: one line saying what could go wrong
Manual checks:
- first thing the owner should look at
- second thing
```
- The heading is case-insensitive. The section ends at the next `#` or `##` heading.
- `Risk:` is one line.
- `Manual checks:` is on its own line, followed by `-` or `*` bullets.
- The first line-anchored ` ```mermaid ` block in the document is the diagram; it is shown in its own place and removed from the document text. A heading or fence inside another code fence does not count.
- Anything missing shows as "not provided" for that feature; it is never dropped silently.

## Keep feature documents lean
Write what a reviewer needs and add detail only where the feature needs it. Nothing is cut: `prepare` has no size limit of its own. What does not fit in the PR body (65,536 bytes) goes, whole and in order, to PR comments (marked `<!-- wolfpack-release-part:N -->`, long sections split at line boundaries with fences closed and reopened); the body ends with "Continued in comments: ...". If the Risk and Manual checks lists, or the list of unreadable work items, would not fit in the body, they move to the first comment.

## Re-running prepare
Running `prepare` again updates the same PR. It **overwrites the PR body** and **edits its own comments** (only comments it wrote, with its marker, as the authenticated `gh` user) in place, adds new ones, and deletes leftovers. **Any edit the owner made to the body or to those comments is lost.** The owner's own comments are never touched. Put owner notes in a separate comment.

## One-commit fixes: the `fixes` branch
A fix that belongs to no feature does not get its own PR. A standing `fixes` branch, cut from `stable`, collects those one-commit fixes and is opened as **one rolling PR** weekly, or when it holds 5 commits. A lone PR is only for a fix the owner calls urgent. This is a convention; there is no command for it.

## Public and private repositories
The private repo keeps full history and its working branch. The public repo has a fresh single-commit history and takes outside PRs. Its remote is never hardcoded: pass it yourself or set `WOLFPACK_PUBLIC_REMOTE`. `packages/devtools/src/public-sync/public-sync.mjs` moves changes across; it is local only and never pushes (`--help` lists the options).

1. A public PR is checked by the fork-safe CI and merged on the public default branch.
2. Fetch it: `git fetch <public-remote> pull/<n>/head:public-pr-<n>` (or the merge commit).
3. `node packages/devtools/src/public-sync/public-sync.mjs import public-pr-<n> --pr <n>` cuts `public-pr/pr-<n>` from `--base <branch>` (or `WOLFPACK_PRIVATE_BASE`; no default), applies the diff with `git apply --3way --index` and commits it with the original author and a `Public-PR: <n>` trailer. It refuses a change that touches a path in `public-export.exclude`.
4. Push that branch to the private repo and open a PR into your base branch. It ships with the next release.
5. After a release, fetch the public default branch into a local branch and run `node packages/devtools/src/public-sync/public-sync.mjs export <private-ref> --public-branch <that branch> --message "<msg>" --author-name <n> --author-email <e>` (both author and committer; `--use-git-identity` uses your git config instead) (`--initial` for the very first commit, `--dry-run` to list added, changed and removed files). It builds the tree of `public-export.exclude` at that ref without touching your working tree, runs the privacy denylist on exactly those files (refuses on a hit), and makes one commit on top of the public branch, with AI trailers (Co-authored-by, Signed-off-by, Generated-by naming Claude, Copilot, Codex, GPT, Gemini, Cursor and similar) removed. The commit message goes through the denylist too. It refuses a submodule entry, a public branch checked out in any worktree, and an existing `public-initial`. Files with a NUL byte in their first 8000 bytes count as binary and are skipped by the scan, the same rule as `check-private-terms.mjs`. An unchanged tree prints a notice and commits nothing.
6. A human pushes the printed command to the public repo.

## Owner actions (agents never do these)
- On the `stable` ruleset: require a pull request and the `ci` check, allow merge commits, keep the owner as the bypass actor.
- The `ci` check is affected-only for feature work. For a PR into `stable` (and a push to `stable`) it runs everything: full vitest default project, console tests, tracer, release-smoke and the `eval` job. Live tests are not in CI; `wolfpack run pr -- prepare` runs them. See `docs/testing.md`.
- Confirm that agent tokens cannot merge pull requests.

## Before the repository goes public (owner checklist)
- **Publish from a fresh history.** Cut the public repository as a single fresh commit so no earlier private values remain in history.
- Run `packages/agents/src/repo-hygiene.integration.test.ts` on the rewritten history (`git log -p | grep` for the same fragments) before the first public push.

## Launch: 0.2.0

- The four release components (wolfd, workerd, hubd, console) share one version: `releaseVersion` 0.2.0 in `scripts/release-components.json`. The first stable merge tags all four `v0.2.0`; later merges bump the patch (`v0.2.1`). Main tags are `v0.2.0-main.N`.
- `retiredVersions` in `scripts/release-components.json` lists X.Y.Z cores from earlier pre-release builds: tags whose core is listed are ignored as previous tag and base when planning, and by both manifests, even with an explicit `--version`. The tags stay in git.
- The updater never installs a lower version, so a host still running a retired pre-release build stays idle (no install, no failure, no retry loop); `--now` does not change that. Reinstall 0.2.0 on such a host once by hand; after that updates work normally.
- The desktop app keeps its own 0.4.x line.

