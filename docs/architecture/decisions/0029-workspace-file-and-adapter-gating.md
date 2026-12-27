# 0029. workspace.yaml, the wolf.yaml fallback and adapter capability gating

Status: accepted (work-wolfpack-5VtaFVx F6-6 and F6-7, feature F6). Frozen docs: 01-workspace.md (Notes, Adapters), 07-cli.md. Supersedes the doctor part of decision 0003.

## Context

01 moves the worktrees root, `autosquash` and the merge style out of wolf.yaml into `adapter.config` and gates subagent isolation, the git standard and the git UI on adapter capabilities. It leaves open how the file is found, how stale is detected on the client, what `merge` values exist and what `workspace doctor` checks.

## Decision

1. **Schema and loader.** `packages/workspaces/src/workspace-file.ts` (`parseWorkspaceFile`, `findWorkspaceFile`) owns the file schema. Unknown top-level keys, a non-empty `roles:` block, a bad `adapter.config` and an invalid shape (the F6-3 rules) are refused with every issue listed. The loader looks for `workspace.yaml` at the wolf's workspace dir, then its parents up to the git toplevel. The wolfpack workspace's own file is `workspace.yaml` at the repo root.
2. **adapter.config.** Keys: `homeBranch`, `releaseBranch`, `merge`, `worktrees`, `autosquash`. `worktrees` resolves like wolf.yaml `workspaces.root` (relative to the wolf home, `~/` to the user's home). `merge` is `rebase-ff` (default, today's behaviour: rebase a task branch, then fast-forward) or `merge-commit` (rebase, then `--no-ff`). 01's sample shows `merge-commit`: that is the feature-to-home PR style, which agents do not perform, so the task-to-feature style gets its own value. The hub never sees `adapter.config`.
3. **Fallback.** wolf.yaml `workspaces:` (root, autosquash) is read only when no workspace.yaml is found, with one warning per load logged by wolfd at start. An invalid file is not "absent": defaults apply and the invalid-file warning is logged; the fallback stays off. wolf.yaml is not removed this release.
4. **Capabilities.** Without a file nothing is gated (git capabilities, today's behaviour). With a file, `adapter.kind` decides (`ADAPTER_CAPABILITIES`). wolfd passes the capabilities to the subagent manager and the server. `isolate: false` gives no worktree, branch or writer guard (children run in place, with a notice when a worktree was asked). `status: false` gives threads no `workspace`, so the console draws no git row, popover or branch graph and its two routes answer 404; no console code gates on kind. `engine/fence.ts` needs no change: fences exist only for worktrees, which are never created.
5. **Standards.** `standards.needs` in the file maps a standard to the capabilities it requires; default `git: [status, history]`. `discoverAgents` and `loadAgent` take optional `capabilities` and `standardNeeds` and leave out a standard whose needs are false. The override order (`<cwd>/.pi/standards`, `<agentDir>/standards`, bundled) is unchanged, and with no capabilities declared every standard applies.
6. **Sync.** `workspace push [name] [--file]` sends the file's shape through `workspaces.putShape` with `basedOnRevision` taken from `.wolfpack/workspace-sync.json` next to the file (written by the last successful push; absent = the hub's current revision, a first push). A stale base is refused by the hub (409) and shown as exit 5 with the steps to merge. `workspace doctor <name> [--file]` reads the hub view through the SDK and reports an invalid file, a wrong name, a never-pushed file, a stale marker and a shape that differs from the hub. Findings exit 0. The hub doctor route of decision 0003 was never served and is not used by this verb; the hub-side work-store checks stay with F7.

## Consequences

- The seam tests that used `workspace doctor` as a vehicle for the raw-request error mapping now use `hub rebuild ls`, which still makes a raw request.
- The wolf.yaml fallback is the top-level `worktree:` block that workerd generates (decision 0031); the legacy `workspaces:` mapping was read too until F18-10 removed it (wolf.yaml now refuses it); `workspace.yaml` `adapter.config` always wins, and one warning is logged when the fallback is used.
- Deferred: the wolf.yaml fallback removal (next release), `graduation`, `systems` and `area` keys are accepted but unused, the GitHub `review` capability has no consumer yet.
