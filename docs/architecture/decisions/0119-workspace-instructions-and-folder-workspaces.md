# 0119: Workspace instructions held by Wolfpack, and the folder workspace

Status: accepted by the owner, 2026-12-08 (work-wolfpack-1RE977G, feature work-wolfpack-54jbZ5M). Adds to [workspace.md](../workspace.md) (F6) and 0025, 0026, 0029. Design docs 01 to 14 stay frozen; this records additions.

## Context

- A workspace today is a registry domain plus a versioned shape on the hub. Git details live in `workspace.yaml` (`adapter`, `standards.needs`), which the hub never sees (`packages/workspaces/src/workspace-file.ts`; workspace.md "Adapters and capabilities").
- Instructions today are files. `packages/harness/src/wolfd/context/context.ts` loads the wolf identity (`<wolf-home>/agent/AGENTS.md`), then the nearest `AGENTS.md` walking up from the cwd. Standards are `packages/agents/standards/*.md` (design, git, handoff, output, reading, routine-brief, testing, verify-ui). A profile in `packages/agents/agents/*.md` names its standards in a `standards:` line (worker: `testing, git, verify-ui, output`). `loadStandard` (`packages/agents/src/discover.ts`) reads fresh each time: `<cwd>/.pi/standards`, then `<wolf-home>/agent/standards`, then the shipped default. `DEFAULT_STANDARD_NEEDS` drops `git` when the adapter lacks `status` and `history`.
- Groundwork already exists. `folder` is already an adapter kind: design 01-workspace.md calls it the default and says a workspace "is not a git repo"; `ADAPTER_KINDS` and `ADAPTER_CAPABILITIES` in `packages/work/src/shape.ts` give it `isolate`, `status`, `history`, `review` all false; `packages/workspaces/src/settings.ts` (`capabilitiesOf`) and `workspace-file.ts` read it. KB entries kb-wolfpack-1vHwDYx (F6) and kb-wolfpack-o9irLiL (restructure step 1) record the same: with the folder adapter the git standard is skipped and git panels are hidden. What was never built is a folder that holds the workspace's files, and with no file the code infers `git` (`settings.ts`).
- Design 01 also says the hub copy strips `standards` (they hold repo paths). This ADR deviates on purpose: it adds hub-held standards *text*, a different thing from the path list in `workspace.yaml`.
- So instructions need a repo (or a wolf-home override), and a workspace that is not a git repo (Personal) has nowhere to keep them or its files.

## Decision

A workspace is a Wolfpack thing. It may or may not be a git repo, and nothing requires GitHub.

### 1. Storage: hub-held, revisioned documents

- Each workspace has one **instructions** document and a set of **standards**, each a named markdown document (`testing`, `git`, `verify-ui`, `reading`, `routine-brief`, and any name matching `/^[A-Za-z0-9][A-Za-z0-9_-]*$/`, the rule `discover.ts` already uses).
- The hub stores them beside the shape (`packages/hubd/src/services/workspaces/workspace-shapes.ts` is the model): `{ name, text, revision, updatedAt, updatedBy }`. `name` is `instructions` or `standard/<name>`.
- Each document has its own integer revision, bumped on every write. A write carries `basedOnRevision`; a stale base is 409 `conflict` with the current document, as for shapes (reliability.md). Last-writer-wins is never silent; the console shows a diff and lets the owner re-apply.
- Deleting a standard writes a tombstone revision, so a stale client cannot resurrect it. A tombstone means the document is absent: a create with `basedOnRevision: 0` over one succeeds and writes the next revision.
- The hub's per-document write lock is per process, so the revision check assumes a single hubd; a multi-process hub would need a file lock.
- DELETE carries `?basedOnRevision=N` and a stale base is 409, as for PUT. Deleting and recreating a workspace restarts its document revisions at 0.
- Size cap per document (proposed 64 KB). Docs are plain text; the hub does not parse them.
- The hub keeps the last 20 revisions per document for history and revert. Revert is a new revision.

### 2. Routes and SDK (sketch)

- `GET /v1/workspaces/:id/instructions` answers `{ instructions: Doc | null, standards: Doc[] }` with revisions and no text (a manifest), or with text via `?text=1`.
- `GET|PUT|DELETE /v1/workspaces/:id/instructions/:name`, where `:name` is `instructions` or a standard name. PUT body `{ text, basedOnRevision }` answers `{ revision }`. `GET .../:name/revisions` lists history.
- Permission: read for paired scopes and wolf scopes of that workspace; write owner-only (like `PUT .../shape`, 0026). Auth is `ROUTE_SCOPES` (reads: the readers set; writes: owner only) plus `ownerCaller` in the handler, the same as the shape push; there is no `ROLE_PERMISSIONS` entry. Document names are lower-case (`/^[a-z0-9][a-z0-9_-]*$/`).
- Event `workspace.instructions-changed {workspace, name, revision}`, in the same group as `workspace.shape-changed`.
- SDK names are flat: `workspaces.instructionsList`, `instructionsGet`, `instructionsPut`, `instructionsDelete`, `instructionsRevisions`, and `workspaces.branches` (not `workspaces.instructions.*`). The hub instructions routes are in both `ROUTES` (`packages/protocol/src/routes.ts`, scope `hub`) and `V1_ROUTES` (`packages/protocol/src/v1/routes.ts`), plus the client ops; strict conformance applies.
- CLI: `workspace instructions pull|push|seed` (see 7). `pull` writes `.wolfpack/instructions/<ws>/` by default (`instructions.md`, `standards/<name>.md`) with a `.state.json` of revisions. `push` and `seed` mirror `adapter.config.instructions` in `workspace.yaml` to `instructionsSource` on the hub.
- Console: an Instructions tab on the workspace page with editor, revision list and the 409 diff.

### 3. Injection into a thread's prompt

- At thread start wolfd resolves the thread's workspace and fetches the manifest. It loads the instructions text and appends it to the context files `context.ts` builds, labelled `Workspace instructions (<workspace>, r<revision>)`.
- Precedence, highest first: (a) workspace instructions from the hub; (b) the repo `AGENTS.md` found by the walk, only when the workspace has not opted out (section 6) and no hub instructions exist; (c) the wolf identity file, which always loads first and is about the wolf, not the workspace.
- When the hub doc exists, the root `AGENTS.md` is not loaded for that workspace's threads. Two sources of rules for one job is how they drift. Nested `AGENTS.md` in subfolders still load alongside the hub doc (owner decision 3).
- Caching: wolfd keeps the manifest per workspace and revalidates with `ETag`/revision at each turn start (one cheap GET), and refreshes on `workspace.instructions-changed`. A new revision applies on the thread's next turn, not mid-turn. The loaded revision is recorded in the thread's activity so a transcript says which rules applied.
- Hub unreachable: use the last fetched copy (kept on disk under the wolf home), flagged stale; with no copy, fall back to repo files for git workspaces and to nothing for folder workspaces, with one warning. A thread never fails to start because of instructions.

### 4. Standards per job type

- Profiles keep naming standards in frontmatter (`standards: testing, git, ...`). This is the map from agent type to standards: worker gets testing, git, verify-ui, output; reviewer, scout, planner and the others get what their profile names. No change to profile files.
  - Note (2026-12-27): the worker no longer gets verify-ui (workers have no browser); it lists the screens and states to check instead.
- Resolution of one standard name for a spawn: workspace standard from the hub, then project `.pi/standards`, then wolf `agent/standards`, then the shipped default. The hub always wins (owner decision 2). This reverses the order `loadStandard` in `packages/agents/src/discover.ts` has today (project first); that function changes in the build.
- `standards.needs` keeps filtering. It stays in `workspace.yaml` for git workspaces and becomes part of the adapter kind's defaults for `folder` (`git` needs `status`, `history`, so the git standard is never sent to a folder workspace even if a doc of that name exists). The hub copy of a standard whose needs are unmet is still stored, just not injected.
- A new standard added by the owner reaches a profile only if the profile names it. The console profile editor lists the workspace's standards as choices.
- Subagent briefs: wolfd passes the workspace id with the spawn; the resolution above runs in the child, so the parent never has to paste standards.

### 5. The folder workspace (existing adapter kind, new on-disk layout)

- No new kind: `folder` exists (see Context). This adds what design 01 left open: where its files live and how threads run in it. Files live in `<wolf root>/workspaces/<workspace>/` on the machine the wolf runs on (beside the worktrees root that `resolveWorkspacesRoot` in `packages/workspaces/src/settings.ts` returns). The folder is created when the workspace is created. Nothing syncs; moving machines means copying the folder.
- Capabilities stay as built in `ADAPTER_CAPABILITIES.folder`: `isolate`, `status`, `history`, `review` all false. Consequences already built into workspace.md: no git row, popover or branch graph for its threads, and the two git routes answer 404.
- Parallel threads in one folder are allowed. When another thread is active in the same folder, the wolf gets a warning in its context and the console shows one on the thread (owner decision 4). No serialisation.
- Threads run with cwd at the folder. No worktree per task (subagent worktree creation checks `isolate`, `harness/wolfd/subagents.ts`): a task thread and its subagents share the folder, so the brief says so and the planner serialises tasks that touch the same files. Subagents run in place; shipping a task is `task_done` with no merge step and no ship confirmation card for branches.
- Instructions and standards are still hub-held, so the folder holds only the user's own files. A `.wolfpack/` marker inside the folder holds the workspace id (for `workspace doctor`).
- The folder is ensured lazily by wolfd on first use and on thread resume (`ensureFolderWorkspace`), not at workspace creation: the hub cannot create folders on the wolf's machine.
- Personal is the first folder workspace. Its folder is created empty; moving it to git later means switching its adapter plugin (section 9); conversion tooling is out of scope.

### 6. Git opt-out

- New field in `workspace.yaml` under `adapter.config`: `instructions: hub | repo` (default `repo` for existing workspaces so nothing changes silently). `hub` means: repo `AGENTS.md` and `.pi/standards` are not read for this workspace; the hub documents are the only source.
- Because the hub never sees `adapter.config`, the choice is also mirrored as a hub-owned optional field `instructionsSource` on the stored shape (set through `PATCH /v1/workspaces/:id` settings, carried across a shape push like `gates`, `SHAPE_VERSION` unchanged; absent means `repo`, `hub` for the folder adapter), the one place wolfd and the console read. `workspace doctor` reports a mismatch with the file.
- `repo` mode with hub docs present still lets the hub docs win (section 3), so `instructionsSource` only decides whether the repo files are also read when hub docs are missing. Folder workspaces are always `hub`.

### 7. Migration

- `workspace instructions seed <workspace>` reads `AGENTS.md` and `packages/agents/standards/*.md` from the repo and PUTs them as revision 1, once, skipping names that already exist.
- Seed the wolfpack workspace first, then flip `instructions: hub` and delete or shrink the repo `AGENTS.md` to a pointer ("rules live in Wolfpack: workspace instructions").
- The shipped standards in `packages/agents/standards` remain the defaults for workspaces with no hub copy, so a new workspace works with no setup.

### 8. Graph data

- A workspace node groups its work items, threads and KB entries (the data `GET /v1/graph` already carries by domain). `workspace` becomes a node kind with edges to those groups; no new store.
- For git workspaces, a branch tree: home branch, feature branches, task branches and worktrees, each with ahead/behind/merged and links to the owning thread and work item. Source: the existing read-only git routes (`GET /v1/threads/:id/git`, and the console's `workspaceGraph` in `apps/console/src/server/thread/branch-graph.ts`), aggregated per workspace rather than per thread. Needs one new read, `GET /v1/workspaces/:id/branches`, answered by wolfd from `git for-each-ref`, with the thread and work item found from the `feat/<id>-` and task branch naming. The route is in `ROUTES` and the client ops, not `V1_ROUTES`, because the hub relays it to wolfd. wolfd answers only for its own workspace id (the `workspace.yaml` name, then folder id, then directory name) and returns 404 for any other.
- Folder workspaces show the node and its items but no branch tree (capability off).

### 9. Adapters are plugins; git is the first

Owner direction: git is a plugin, not a core feature, so others can use another VCS or CI/CD pipeline and still use Wolfpack workspaces.

- The workspace core is VCS-agnostic. Adapters (`folder`, `git`, future ones) are plugins that provide capabilities (`isolate`, `status`, `history`, `review`) and branch-tree data. Git is the first adapter plugin. Design 01 already calls an adapter "a plugin" and lists adapters among plugins; the parent initiative work-wolfpack-790XRd8 ("one API, systems and plugins") is not cited in the earlier design docs, so this ADR is the record.
- Already fits: `ADAPTER_KINDS` and `ADAPTER_CAPABILITIES` in `packages/work/src/shape.ts`; code asks capabilities, not kinds (`can` in `packages/workspaces/src/settings.ts`); the console draws no git row without `status`.
- To move for a true plugin (listed, not done): `ADAPTER_KINDS` is a closed list in the shape and needs a registry; `packages/workspaces` (git.ts, isolation.ts, guard.ts) is git code inside core; `settings.ts` infers `git` with no file; `apps/console/src/server/thread/branch-graph.ts` and `thread-api.ts` run git directly instead of calling an adapter; `harness/wolfd/subagents.ts` creates worktrees itself; `adapter.config` keys (`homeBranch`, `merge`) are git-specific in `workspace-file.ts`; the `/v1/threads/:id/git` and the new branches route are git-named.
- Folder to git is a switch of adapter plugin. Conversion tooling is out of scope here.

## Docs impact

This task edits no other doc. A later task changes:

- [workspace.md](../workspace.md): instructions documents, `instructionsSource`, folder layout, new capability notes.
- [contract.md](../contract.md) and [sdk.md](../sdk.md): the new routes, event and `workspaces.instructions` surface.
- [thread.md](../thread.md) and [work-hub.md](../work-hub.md): prompt injection at thread start, hub storage.
- [graph-activity.md](../graph-activity.md): workspace node and branch tree.
- [cli.md](../cli.md) / [cli-commands.md](../cli-commands.md): `workspace instructions pull|push|seed`.
- Root `AGENTS.md` and the workspace doc (`docs/architecture/workspace.md`) are not edited (frozen / owned by migration); this ADR is the deviation record.

New docs: an owner and developer guide on workspaces (git, folder, instructions, opt-out; `docs/workspaces.md`) and an architecture page, `docs/architecture/instructions.md`, for the instructions store and wolfd injection.

## Consequences

- Instructions are edited and versioned in one place, with history, and no repo is needed to have rules.
- One extra GET per turn; mitigated by ETag.
- Repo `AGENTS.md` stops applying once a workspace opts in, so teammates reading the repo see only a pointer.
- Folder workspaces have no isolation or undo; the owner accepts that for personal files.

## Decisions (owner, 2026-12-08)

1. Revision cap 20 and size cap 64 KB: kept as proposed.
2. Standards: the hub always wins. Order: hub, project `.pi/standards`, wolf `agent/standards`, shipped default.
3. Nested `AGENTS.md` in subfolders still load alongside the hub instructions; only the root file is replaced.
4. Parallel threads in a folder workspace are allowed, with a warning to the wolf and in the console. No serialisation.
5. Editing instructions and standards: owner only.
6. Git is a plugin (section 9). Folder to git is an adapter switch; conversion tooling is out of scope.
7. Moving the wolf identity (`agent/AGENTS.md`) to the hub: not decided, a later question.

## Graph implementation notes

- The branch tree of a git workspace is read through `GET /v1/workspaces/:id/branches`: a wolfd route (`GitInfo.branches`, cached 5 s, at most 40 branches), relayed by the hub to the first live wolf subscribed to the workspace. It sits outside the cached `/v1/graph` snapshot, so the snapshot stays small and the tree is as fresh as git. A folder workspace has no status capability and answers 404.
- `work → ws` `in` edges are new relative to `11-graph.md`; the console reads them as workspace bubbles (`workspace-groups.ts`).
- `br:<ws>:<branch>` node ids are console-local: the hub graph never carries them, and nothing persists or addresses them.
