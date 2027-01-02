# Workspaces

A workspace is a Wolfpack thing: a named place with work items, knowledge, rules and (optionally) files. It does not need GitHub. It does not even need git.

For the build details see [architecture/workspace.md](architecture/workspace.md) and [architecture/instructions.md](architecture/instructions.md). The decision is [0119](architecture/decisions/0119-workspace-instructions-and-folder-workspaces.md).

## Git or folder

Each workspace has an **adapter**:

- **git**: the files are a git repo. Tasks get their own branch and worktree, threads show a git row, and the owner merges work. Branch names, the home branch and merge style live in the repo's `workspace.yaml`.
- **folder**: the files are a plain folder. No branches, no worktrees, no git row. Personal is the first folder workspace.

A folder lives at `<wolf root>/workspaces/<workspace>/` on the machine the wolf runs on. wolfd creates it the first time it is needed. Nothing syncs it; to move machines, copy the folder. Threads run with that folder as their working directory.

Several threads may work in one folder at once. When another thread is active there, the wolf gets a warning in its context. A task and its subagents share the folder too, so keep tasks that touch the same files apart. Finishing a task is `task_done` with no merge.

## Instructions and standards

- **Instructions** are the workspace's rules for any wolf working in it. One document.
- **Workspace rules** are your own additions, such as how work is merged, how big a pull request may be and who releases. They are added after the instructions, the repo's `AGENTS.md` included, and win where they differ from it or from a standard. They do not change safety limits or tool permissions. They follow the directory being worked in: a thread or sub-agent in another workspace's repo or worktree gets that workspace's rules, and one in no known workspace gets none. If another workspace's rules cannot be read, the prompt says that merging, releasing and pushing need your word. A new sub-agent gets them when it starts; a running one keeps those.
- **Standards** are named documents (testing, git, verify-ui, and so on). An agent profile lists the standards it wants; the workspace supplies the text.

They live on the hub, with history, so no repo is needed. Only the owner can edit them. Up to 64 KB each; the last 20 revisions are kept.

A hub instructions doc replaces the repo's root `AGENTS.md` for that workspace. Nested `AGENTS.md` files still apply. For standards, the hub copy wins, then `.pi/standards` in the project, then the wolf's own, then the shipped default. A workspace with no hub documents still works on the shipped defaults.

A change reaches a running thread on its next turn.

### Edit in the console

Pack › Domains, pick the workspace, open Instructions. At the top, write the workspace rules. Below it you can switch where instructions come from (hub or repo), edit the text, edit standards and see history. If someone saved first, the panel says it changed elsewhere; reload and re-apply your edit.

### Edit with the CLI

```
wolfpack workspace instructions pull <ws>   # files in .wolfpack/instructions/<ws> (rules in rules.md)
wolfpack workspace instructions push <ws>   # send changes; skips docs the hub moved
wolfpack workspace instructions seed <ws>   # first load from the repo's AGENTS.md and standards (.pi/standards wins)
```

To move a git workspace to the hub: `seed`, set `instructions: hub` under `adapter.config` in `workspace.yaml`, `push` (this mirrors the choice), then shrink the repo `AGENTS.md` to a pointer.

## Test rules

A workspace can say how agents run tests. Without a `tests:` block nothing is enforced.

```yaml
tests:
  run: make test FILES=<files>      # the one approved command, shown in the refusal
  direct: [pytest, "python -m pytest"]   # commands that bypass it
```

An agent's bash command (home, feature and subagent threads; never the owner's own shell) is split at `;`, `&&`, `||`, `|`, `&` and newlines. A command that starts with one of the `direct` patterns is refused with `this workspace runs tests with: <run>`. A pattern is space-separated words, not a regex. Each word matches exactly; `*` matches any number of words, including none. Leading `VAR=x` is skipped and the first word may carry a path, so `pnpm * test` matches `pnpm test`, `pnpm -r test` and `pnpm --filter x test`, but not `pnpm test:live`, and `vitest` matches `./node_modules/.bin/vitest`. Only the start of a command is checked, so `grep vitest package.json` is fine. A bad block is ignored with a warning; it never stops the workspace loading.

## On the graph

Each workspace is a bubble. Its work items, threads and KB entries sit in it. A git workspace can also show its branch tree (home, feature and task branches with ahead/behind). That tree is read live from the wolf's repo, not stored in the hub graph. A folder workspace has no tree. The console draws the tree on the canvas: branch nodes join the workspace's bubble (there is no separate workspace node, only the bubble). Home hangs off the workspace, feature branches off home, task branches off their feature; a feature with a work item links to it. Colours: green ahead, amber behind, orange both, blue even, merged grey with a dim ring. At zoom the labels read `+a/-b`. Click opens the live thread, else the work item. The data route is `GET /v1/workspaces/:id/branches`, fetched for up to 12 workspaces (404 means none), refetched on `graph.changed` and every 30 s while the page is visible.
