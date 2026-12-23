# Workspaces, kinds, stages, adapters

Status: as built by F6 (`work-wolfpack-5VtaFVx`). The design lives in the frozen restructure docs: 01. Workspace, 05. Kinds and stages, 03. Pack section 1. Where the build differs, the decisions say so: [0025](decisions/0025-workspace-shape-as-built.md), [0026](decisions/0026-workspace-routes.md), [0027](decisions/0027-roles-and-permission-table.md), [0028](decisions/0028-stage-rules-and-start-gate.md), [0029](decisions/0029-workspace-file-and-adapter-gating.md).

Workspaces are not tied to GitHub or git: the adapter says whether files are a git repo or a plain folder (0119). Hub-held rules are in [instructions.md](instructions.md); the owner guide is [../workspaces.md](../workspaces.md).

Related as-built pages: [work.md](work.md) (items), [contract.md](contract.md) (routes, errors, events), [reliability.md](reliability.md) (revisions, ETags).

## Shape

A workspace is a registry domain plus one stored, versioned shape (`packages/work/src/shape.ts`, stored by `packages/hubd/src/services/workspaces/workspace-shapes.ts`). The shape holds:

- **kinds**: `name`, `role` (`container`, `deliverable`, `unit`, `note`), allowed `parents`, `needsCriteria`, and an optional per-kind `stages` subset (0025). The default shape: initiative (container), feature (deliverable), task, issue, spike (units), idea (note, stages `idea` open and `cancelled` closed).
- **stages**: ordered, each in one of six phases (`open`, `ready`, `active`, `waiting`, `done`, `closed`).
- **gates** (`graduate`, `archive`, `reassign`: `owner` or `none`) and **roles** (derived, read-only, see below).

Code decides behaviour from the role or the phase, never from a kind or stage name. `DEFAULT_WORKSPACE_SHAPE` is the one place the default names live; `KB_WORKSPACE` in `@wolfpack/kb-core` is that shape. Helpers that need a concrete name (creating the Inbox, shipping) ask the shape: `kindOfRole`, `activeStageName`, `doneStageName`.

Every shape write bumps a revision. A push carries `basedOnRevision`; a stale base is a 409.

## Roles and permissions

Roles are defined once, per wolf, in `pack.yaml` (`roles.<workspace>`). No role means no access. The shape's `roles` is filled from the pack on every read and never stored from a request. `ROLE_PERMISSIONS` (`packages/work/src/roles.ts`) is one ladder:

| Role | Permissions |
|---|---|
| reader | read |
| contributor | read, write-items |
| owner-assistant | read, write-items, assign, approve |
| librarian | all of the above, curate-kb |

The checks sit at the contribute check, the Work proxy (worker create and patch need write-items) and the approval routes (deciding a request is owner-only; no wolf role decides, the `approve` permission is not consulted yet). Owner and console tokens are never asked. `reads` was removed from `pack.yaml`; an old file loads each entry as `contributor`, what it granted before, with a warning per wolf (0027).

## Routes, SDK, CLI

- `GET /v1/workspaces`, `GET /v1/workspaces/:id`, `POST /v1/workspaces`, `PATCH /v1/workspaces/:id` (label, description, color, gates; never roles), `DELETE /v1/workspaces/:id`, `PUT /v1/workspaces/:id/shape` (`{shape}` with `basedOnRevision`, answers `{revision, shape}`), the instructions routes (see Instructions below). List and get are open to paired scopes; the rest are owner-only (0026).
- SDK: `workspaces.list/create/get/update/delete/putShape` and `workspaces.instructionsList/instructionsGet/instructionsPut/instructionsDelete/instructionsRevisions`.
- CLI: `workspace add|rm|push|doctor` and `workspace instructions pull|push|seed`. `push` sends the file's shape with the base revision from `.wolfpack/workspace-sync.json`; `doctor` reports an invalid file, wrong name, never pushed, stale marker, or a shape that differs from the hub.

## Events

`workspace.shape-changed {workspace, revision, previous}` on every shape write (create, push, gate or role update). `workspace.instructions-changed {workspace, name, revision}` on every instructions or standards write. The work ledger events (`work.created`, `work.staged`, `work.archived`, ...) are in [work.md](work.md).

## workspace.yaml and the fallback

`workspace.yaml` (parsed by `packages/workspaces/src/workspace-file.ts`) holds the shape, `adapter` (`kind`, `config`: `instructions` = `hub` or `repo` (0119), and, for the git adapter only, `homeBranch`, `releaseBranch`, `merge` = `rebase-ff` or `merge-commit`, `worktrees`, `autosquash`) and `standards.needs`. Unknown keys are refused. The hub never sees `adapter.config`. wolf.yaml `workspaces:` (root, autosquash) is read only when no file is found, with one warning at wolfd start. An invalid file is not absent: defaults apply and the fallback stays off (0029).

## Adapters and capabilities

`adapter.kind` selects `ADAPTER_CAPABILITIES`. With no file nothing is gated. Gating sites:

- **isolate** off: no worktree, branch or writer guard for subagents (children run in place).
- **status** off: threads get no `workspace`; the console draws no git row, popover or branch graph and its two routes answer 404. No console code checks the adapter kind.
- **Standards**: `discoverAgents` and `loadAgent` leave out a standard whose `standards.needs` capabilities are false (default `git: [status, history]`, which applies to the git adapter; the folder adapter has neither capability, so it never gets the git standard).

### Folder adapter

`folder` has `isolate`, `status`, `history` and `review` all off. Its files live in `<wolf root>/workspaces/<workspace>/`, created lazily by wolfd (`ensureFolderWorkspace`, `packages/workspaces/src/folder.ts`) on first use and on resume. Threads run there with no worktree, no git row and no merge step. Parallel threads are allowed; a thread told another is active in the folder gets a notice (`parallel-folder.ts`). The hub cannot create the folder.

## Instructions

The hub holds one instructions document and named standards per workspace, revisioned, owner-edited (0119). Routes `GET|PUT|DELETE /v1/workspaces/:id/instructions[/:name[/revisions]]`; event `workspace.instructions-changed {workspace, name, revision}`; hub-owned shape field `instructionsSource` (`hub` or `repo`), mirrored from `adapter.config.instructions` by the CLI. Details: [instructions.md](instructions.md).

## Stage rules

`@wolfpack/work` `rules.ts` answers every rule from a shape (0028):

- `transitionError`: refuses an unknown stage, a stage outside the kind's `stages`, a `needsCriteria` kind entering ready or later without criteria, and a container entering a done or closed phase. `waiting` is manual and exits only to the stage it came from, by the owner or the assignee.
- `placementError`, `dependencyError`, `shipDecision`, `followsIntoActive`, `canGraduate`, `readyToGraduate`.
- `startPlan`: claim became start; it moves the item to the first active stage and the parent follows.
- `childComplete`: a child counts as complete when its phase is done or closed, or it is archived.

## Archived is a flag (F6-11)

`archived` is an item field, not a stage. `{type: "work.archived"}` sets it. Graduation sets the flag and the graduation date, so a graduated item is archived and has a date; an item archived alone has no date. Old ledgers with `stage: "archived"` still parse and fold to the flag; `hubd work-migrate-archived --data-dir <dir> [--dry-run]` rewrites them (owner-run, hub stopped, backs the ledger up first, idempotent, not run at startup). **Deploy order:** ship the hub, the migration and the console together (stop hubd, migrate, start the new hubd, update the console); an old console against a migrated hub shows archived items on its boards. See 0028. `PATCH {stage:"archived"}` stays on the wire and is mapped to the archive op until F7. `canGraduate` refuses an archived item.

The console tells the two apart: `graduated` is the date, `archived` is the flag, `isRetired` is either. Both are hidden unless "Show graduated" is on.

## Inbox

The Inbox is the container-flagged item of a domain (`ensureInbox`). It is found by the flag only; the title never decides, in the kb, the memory extension or the console (`isInboxContainer`). It is created with the shape's first deliverable kind and first active stage. The synthetic Ideas folder in the selector is UI-only.

## Deferred

- F7: `/v1/work` routes (the `stage:"archived"` wire value, storage format, `/hold`, direct assign by owner-assistant).
- F8: KB store and `curate-kb` enforcement.
- F10: wiring the gate values (`graduate`, `archive`, `reassign`) into the approve check.
- Removal of the wolf.yaml `workspaces:` fallback (next release); `graduation`, `systems` and `area` keys are accepted but unused; the GitHub `review` capability has no consumer.
- Console and memory UI text that names kinds in prose, and the default-shape constants themselves, stay as defaults.

## Design decisions

Settled by the owner during the restructure design; they hold unless a decision record above says otherwise.

### Workspace

1. A workspace maps 1:1 to a KB domain, plus an `area` field.
2. Graduation runs on the hub, not on a wolf.
3. Stages and kinds are per workspace, with today's list as default.
4. PATCH batch stays.
5. Approval gates are workspace settings, owner by default.
8. File and hub disagree: the hub wins on roles and gates, the file on the rest.
9. Observations sent to the hub: full text of tagged ones, capped.
10. Graduation cost: a per-graduation cap only.
11. Pinned wolves are not a concern for the cutover.
12. Wolves work in any workspace. The workspace is set per thread. Roles are permission only.
13. A wolf is a persona: one per machine by default, more allowed.
14. Use only "workspace" in new code, docs and the CLI. "Domain" only names a workspace's KB.
15. Focus is hard state in code. A classifier may raise a switch card; code, not the model, does the switch.
16. Notes from turns before a switch card is answered are held, then filed by the answer.

### Kinds and stages

1. Adopt roles and phases. Names are free per workspace.
2. Four fixed roles: container, deliverable, unit, note.
3. Waiting is a real stage, alongside the derived dependency chip.
4. Cancelled is a stage. Archived and graduated are flags.
5. Recurrence is a future feature. The flag is reserved.
6. Default shape is goal > initiative > feature > task, with deliverables nested at most 2 levels (editable).
7. Every kind can stand alone. The Inbox is a view.
8. Standing is an optional flag, not part of the container role. (Today it exists but is initiative-only; `container` is a separate flag used only by the Inbox.)
