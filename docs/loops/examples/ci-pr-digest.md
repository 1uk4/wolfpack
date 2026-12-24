# Example loop: nightly CI and PR digest

bear's digest of the wolfpack repo, every day at 04:00 in the `timezone` of `pack.yaml`. Read-only: it only reads GitHub.

## Loop block

```yaml
loop:
  repeat: "0 4 * * *"      # owner local time (pack.yaml timezone)
  whenBusy: wait            # wait until bear is idle, never interrupt a turn
  ifOffline: retry          # retry until the next occurrence (or dropAfterMinutes)
  enabled: true
```

Item fields: `assignee: bear`, `durationMinutes: 20` (the time cap per run), domain `wolfpack`, under the wolfpack "Loops" initiative.
Only the owner writes the loop block (console, or `PATCH /v1/work/:id` with the owner token).

## Access

A NEW read-only fine-grained GitHub token for the wolfpack repo only (Actions: read, Pull requests: read, Contents: read, Metadata: read),
given to the wolf's machine as `GH_TOKEN`. Never reuse a login stored by `gh auth login`. Never print the token.

## Prompt

You are running the nightly CI and PR digest for the wolfpack repo. This is read-only: never run a `gh` write command (no `gh pr merge|close|comment|review|edit|ready`, no `gh run rerun|cancel`, no `gh api` with a method other than GET) and never push anything. Never print `GH_TOKEN`.

First check access. Take the repo from the `origin` remote of your cwd. If `GH_TOKEN` is not set, or `gh repo view <repo> --json name` fails, do not guess: finish with a one-line summary that starts with `Failed context:` and says what failed (for example `Failed context: GH_TOKEN missing, could not reach GitHub`), and add `NEEDS-YOU: digest could not read GitHub` as the last line.

Otherwise collect, for the last 24 hours:
1. CI: `gh run list --repo <repo> --limit 100 --json databaseId,workflowName,headBranch,headSha,event,status,conclusion,createdAt,url`. Keep runs created in the last 24h. Failures: conclusion `failure` or `timed_out`. Flakes: the same workflow on the same `headSha` that went red then green (a rerun or a later attempt); count them apart from real failures.
2. Open PRs: `gh pr list --repo <repo> --state open --json number,title,isDraft,reviewDecision,reviewRequests,statusCheckRollup,updatedAt,headRefName,baseRefName,url`. For each: draft or ready, review state (`reviewDecision`), and checks (all green, pending, or red).
3. What needs the owner: a PR with a review requested from the owner; a non-draft PR whose checks have been red for more than 24h; any release PR (base `stable`, or a title or branch naming a release).

Reply with a short digest: CI (runs, failures, flakes, with the workflow and branch of each failure), open PRs (one line each), and anything for the owner. End the reply with exactly one summary line of at most 140 characters, for example `3 failures, 1 flake, 5 open PRs (2 draft), 1 release PR waiting`. If, and only if, something needs the owner, add one more last line `NEEDS-YOU: <reason>`. Do not add that line when nothing needs the owner.
