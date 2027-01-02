# Workspace instructions and standards

Status: as built for work-wolfpack-54jbZ5M. Decision: [0119](decisions/0119-workspace-instructions-and-folder-workspaces.md). Owner guide: [workspaces.md](../workspaces.md). Shape and adapters: [workspace.md](workspace.md).

## The store

The hub keeps, per workspace, one **instructions** document and any number of **standards**. Each is markdown text with an integer revision.

- Names: `instructions`, `rules` (workspace rules, below), or a standard name matching `/^[a-z0-9][a-z0-9_-]*$/` (lower case).
- A document is `{name, text, revision, updatedAt, updatedBy}`. Max 64 KB. The hub does not parse it.
- Every write bumps the revision. The hub keeps the last 20 revisions per document. A revert is a new revision.
- Deleting a standard writes a tombstone revision (`deleted: true`), so a stale client cannot bring it back.
- Deleting and recreating a workspace restarts the revisions at 0.
- `instructionsSource` (`hub` or `repo`) is a hub-owned field on the workspace. It is set through `PATCH /v1/workspaces/:id` settings and survives a shape push. Absent means `repo`; for a folder workspace wolfd treats it as `hub`.

## Routes

| Route | Use |
|---|---|
| `GET /v1/workspaces/:id/instructions` | Manifest: `{instructions, standards}` with revisions, no text, no tombstones. `?text=1` adds the text. |
| `GET /v1/workspaces/:id/instructions/:name` | One document; 404 if never written. |
| `PUT /v1/workspaces/:id/instructions/:name` | Body `{text, basedOnRevision}`; answers `{revision}`. Owner only. |
| `DELETE /v1/workspaces/:id/instructions/:name?basedOnRevision=N` | Tombstone. Owner only; 404 if absent. |
| `GET /v1/workspaces/:id/instructions/:name/revisions` | Up to 20 revisions, newest first. |

Reads are open to paired scopes and to wolves of that workspace. Writes are owner only. A stale `basedOnRevision` on PUT or DELETE is 409 `conflict`, carrying the current document. Over 64 KB is 400. The routes are in `V1_ROUTES` (`packages/protocol/src/v1/routes.ts`).

SDK (`packages/client/src/routes/ops.ts`): `workspaces.instructionsList/instructionsGet/instructionsPut/instructionsDelete/instructionsRevisions`. (The ADR sketched `workspaces.instructions.list`; the built names are flat.)

## Event

`workspace.instructions-changed {workspace, name, revision}`, next to `workspace.shape-changed`. wolfd marks that workspace dirty.

## wolfd

`WorkspaceInstructions` (`packages/wolfd/src/wolfd/workspace/workspace-instructions.ts`) fetches the manifest with text, keeps it in memory for the synchronous prompt code, and writes it to `<wolfHome>/den/cache/instructions/<workspace>.json`.

- **Refresh.** Before each turn, before each subagent spawn, and when the event marks the workspace dirty. A new revision applies on the next turn, not mid-turn.
- **Hub down.** wolfd serves the cached copy and marks it stale. With no cache it falls back to the repo files for a git workspace and to nothing for a folder workspace, with one warning. A thread never fails to start because of instructions.
- **Instructions precedence.** The wolf identity file (`agent/AGENTS.md`) always loads first. A hub instructions doc then replaces the root `AGENTS.md`. Nested `AGENTS.md` files in subfolders still load. With no hub doc, `instructionsSource: repo` keeps the repo root file; `hub` reads no repo rules.
- **Workspace rules.** The document named `rules` is the owner's additions. wolfd adds it after the instructions (repo `AGENTS.md` files or the hub doc) under `# Workspace rules (set by the owner)`, saying it wins over the repo's instructions and the standards where they differ, and that safety limits and tool permissions are unaffected. Home, feature and loop threads take a change on their next turn. A sub-agent gets the rules as they are when it is spawned and keeps them for its life, while it runs and after. Missing or blank: nothing is added. On the wire and on disk in the hub it is one more entry of `standards`, so an older hub stores it and an older wolfd ignores it (no shipped profile lists a `rules` standard). wolfd, the console and the CLI take it out of the standards, and `standards.needs` does not apply.
- **Which workspace's rules.** They follow the working directory, not the wolf's own workspace (`workspace/rules-scope.ts`). Every claim on the directory is collected: the workspace folder holding it, the one holding its git main checkout, every folder holding a worktree or clone of the same repo (same git directory, or same `origin` in ssh or https form), the `workspace.yaml` names that apply to it, and the host (own checkout, worktrees, clones, den, home). There is no precedence between claims: they all agree, or the owner is asked. Another workspace's rules use the same cache and refresh; after the hub refuses access, the cached copy is dropped. Only rules follow the directory; instructions and standards stay the host's. A directory is looked at again after a minute, or after 5 seconds when the answer was to ask.

Only a missing file or folder, and git saying there is no `origin`, count as nothing there. Any other failure while looking at the working directory or the host (git error, timeout, no read access, too many open files) means ask. Two exceptions, both for other workspaces' repos, make no claim: an `origin` that cannot be read, and a folder that may not be opened. Repos are looked for in each workspace folder and at most two levels below it; a worktree or clone deeper than that makes no claim through its folder's repo list.

| Situation | Whose rules |
| --- | --- |
| All claims name one workspace | That workspace |
| Nothing claims it, and it is under the host's folder | The host's |
| Nothing claims it, anywhere else | No rules added |
| The main checkout is in one workspace folder, a worktree or clone in another | Ask the owner |
| A `workspace.yaml` name differs from the folder it is in | Ask the owner |
| A `workspace.yaml` cannot be read or parsed | Ask the owner |
| A separate clone inside A's folder of a repo B holds | Ask the owner |
| A clone with no `origin`, or one no workspace holds | Decided by where it is |
| Git cannot read the checkout | Ask the owner |
| The rules cannot be read (hub unreachable with nothing cached, or no read access), the host's included | Ask the owner |
| No hub, a hub without workspace documents, a workspace the hub does not know, or one with no rules | No rules added |

"Ask the owner" means the prompt says the rules could not be read, so merging, releasing and pushing need the owner's word.
- **Standards order, first hit wins:** hub standard, project `.pi/standards`, wolf `agent/standards`, shipped `packages/agents/standards`. `instructionsSource` does not change this order (`readStandard` in `packages/agents/src/discover.ts` always tries the project and wolf folders after the hub).
- **`standards.needs`** still filters. A standard whose needed capabilities are off (default `git: [status, history]`) is stored but not sent. A folder workspace never gets the git standard.
- **Subagents.** The workspace id goes with the spawn and wolfd refreshes first, so the child resolves standards itself. The parent need not paste them.

## CLI

`wolfpack workspace instructions pull|push|seed <ws>` (`packages/cli/src/commands/workspace-instructions.ts`).

- `pull [--dir]` writes `instructions.md`, `rules.md` and `standards/<name>.md` under `.wolfpack/instructions/<ws>` (default) and records revisions in a state file there. A document deleted on the hub is removed by the next pull if its file is untouched; an edited file is kept, and a push skips it instead of recreating the document.
- `push` sends changed files with the recorded revision as `basedOnRevision`. A file whose hub revision moved is skipped and a short diff is printed. It also mirrors `adapter.config.instructions` from `workspace.yaml` to `instructionsSource` when they differ.
- `seed` reads the repo `AGENTS.md` and the standards named in `packages/agents/standards/*.md`, taking `.pi/standards/<name>.md` instead where the repo has one, and writes them once, skipping names already on the hub. A `.pi/standards` file with no shipped counterpart is not seeded, and `rules` never is.

## Console

Pack › Domains row opens an Instructions panel (`apps/console/src/systems/pack/views/instructions.tsx`): source toggle, the workspace rules editor, edit, a "changed elsewhere" state on 409, standards list and history. See [console.md](console.md).

## Wolf skills over the API

A wolf's own skills are `<den>/skills/<id>/SKILL.md`; the shared shape and validator are `packages/protocol/src/schema/pack/skills.ts`.

- Routes: `GET /v1/wolves/:name/skills`, `GET|PUT|DELETE /v1/wolves/:name/skills/:id` (SDK `wolves.listSkills`, `getSkill`, `putSkill`, `deleteSkill`).
- The id is the folder name, a slug. A folder with another name still loads into the prompt, is listed `readOnly` and can be read by its exact name; writes are refused.
- Create is a PUT with `If-None-Match: *` (existing: 409). Edit and delete need `If-Match: <etag>` (missing: 400; stale: 412).
- The text needs frontmatter with a one-line `description` (block scalars are refused) and is at most 64 KB; it is stored verbatim, and an edit keeps the file's mode. Delete removes `SKILL.md`, and the folder only when empty.
- Symlinks: a symlinked skill folder or `SKILL.md` is listed `readOnly` (only the linked `SKILL.md` loads into the prompt, not a linked folder), and reading or writing it by id is 403. A symlinked `<den>/skills` is listed and read with every skill `readOnly`, and writes are 403. The list still shows the name and description of a symlinked skill, read through the link; its text is never served by id.
- Writes are the owner's: the hub relay and the signed direct path refuse device, wolf and machine tokens.
- This guards the API, not the disk. A wolf with file tools can still edit its own den, and a process on the machine can call workerd's plain `/v1` or wolfd's socket, which check no token.
- Typed only: `disable-model-invocation: true` (any case) leaves the skill out of the prompt's skills index, so the wolf never starts it itself and it costs no context; `/<skill>` still loads it, and it still hides a pack skill of the same name. With nothing left to list there is no Skills block. Console: Settings > Skills, "Only when I type it"; the list reports `typedOnly`.

## Running a skill with /

An owner message that starts with `/<skill>` (console, voice) gives the model that skill's current text with the message (work-wolfpack-CZz7BWC).

- **Match.** `/word` at the very start of what was typed, against a skill's id, then its frontmatter name (exact, then ignoring case), then its id ignoring case, over `effectiveSkills`. No match: the message goes unchanged, except that a skill folder that is not listed gets one line saying why (unreadable or too big, or a pack skill hidden by another with the same name; hidden skills do not run). Agent, system, hand-off and loop messages never invoke a skill.
- **Read at send time**, also for steered and queued messages, so an edit applies to the next message with no restart. Only a regular file is read. A skill that cannot be read or is over 64 KB becomes one line telling the model so.
- **Block.** wolfd puts `[skill-invocation chars=N sha256=HEX16]` and exactly N characters (name, source, path, body without frontmatter) before the typed text (`packages/engine/src/notices/skill-block.ts`). The thread view and the memory observer remove it only when length and hash match. The hash is no secret, so all other text (every origin, the brief, card answers) is escaped on its way into a conversation (an invisible word joiner inside `[skill-invocation`) and restored on reading: only a block wolfd added is ever hidden.
- **Waiting child.** A message to a subagent still waiting for a slot or its install is kept with who typed it and expanded at delivery; the owner's block goes in front of the whole input. The parent's messages in the same queue invoke nothing.

## Pack-wide skills

Skills every wolf of the pack gets (work-wolfpack-8enz1bf). Same shape and validator as a wolf's own, at most 64 KB, id a slug.

- **Hub.** One document per skill in `<dataDir>/pack-skills/<id>.json`, with the store of the instructions documents: 20 revisions, tombstones, 409 on a stale base.
- **Routes.** `GET /v1/pack/skills` (`?text=1` adds the text), `GET|PUT|DELETE /v1/pack/skills/:id`, `GET /v1/pack/skills/:id/revisions`. PUT takes `{text, basedOnRevision}`, DELETE `?basedOnRevision=N`. Every paired scope reads; writes are owner only. SDK: `pack.skillsList`, `skillsGet`, `skillsPut`, `skillsDelete`, `skillsRevisions`.
- **Event.** `pack.skills-changed {id, revision, deleted}`, pack-wide.
- **wolfd cache.** `<den>/cache/pack-skills/<id>/SKILL.md`, refreshed at boot, on the event and at turn start when older than a minute. Hub down: the cache is served. No cache: no pack skills and one warning. A hub without the route (404): no pack skills.
- **Precedence.** A wolf's own skill hides a pack skill that shares its id or frontmatter name (`effectiveSkills` in `packages/wolfd/src/wolfd/context/context.ts`). `GET /v1/wolves/:name/skills` lists both, pack ones with `source: "pack"` and `overridden: true` when hidden.
- **Next turn.** A changed own or pack skill reaches home, feature and loop threads on their next idle turn, with or without a hub. Subagents have no skills index.
