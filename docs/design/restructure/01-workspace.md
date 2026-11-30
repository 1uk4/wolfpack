# 01. Workspace

**Status:** draft settled. Design only, not built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F6, F7 (graduation), F18. See [14-plan.md](14-plan.md).

## Concepts

| Term | Meaning |
|---|---|
| Workspace | A name, a work-item tree, standards, roles and gates, and one storage adapter. It is not a git repo. |
| Adapter | A plugin that stores and reports on content: `folder` (default), `git`, `github`. |
| Capability | What an adapter can do: isolate, status, history, review. A missing capability turns that feature off cleanly. |
| Work item | Kinds: initiative, feature, task, issue, spike, idea. Default stages: idea, plan, feasibility, approved, in_build, shipped, live, archived. |
| Focus | What a conversation is working on. Memory and knowledge use it to reach work. |
| Area | A part of a workspace. |

- One workspace has one KB domain with the same name, so `work-<workspace>-<id>` ids stay stable. "Domain" only names the KB store.
- **Core:** workspace, work tree, ledger, stages, hierarchy rules, approvals, Focus, events.
- **Plugins:** adapters, graph nodes, console surfaces, the graduation distiller (knowledge).
- Wolves are not tied to a workspace. The workspace is set per thread. Workspace roles are permissions only.

## workspace.yaml

The file sits at the workspace root. The hub keeps a copy of its shape.

```yaml
version: 1
name: wolfpack            # also the KB domain name
title: Wolfpack
area: [console, hub, memory]
adapter:
  kind: git               # folder | git | github
  config: { homeBranch: wolf/1uk4, releaseBranch: stable, merge: merge-commit, worktrees: ./workspaces }
standards:                # files the agents must follow
  testing:   packages/agents/standards/testing.md
  git:       packages/agents/standards/git.md
  verify-ui: packages/agents/standards/verify-ui.md
  reading:   packages/agents/standards/reading.md
  needs: { git: [status, history] }   # capabilities a standard requires
kinds: [idea, initiative, feature, task, issue, spike]
stages: [idea, plan, feasibility, approved, in_build, shipped, live, archived]
placement: { feature: { under: [initiative, null] }, task: { under: [feature] } }
requires: { task: { pastStage: plan, field: successCriteria } }
roles: { owner: [owner], worker: [ranger, howler], librarian: [scribe] }
gates: { graduate: owner, archive: owner, reassign: owner }
graduation: { model: graduation, prompt: .wolfpack/graduate.md, maxCostUsd: 2 }
systems: { memory: { focus: core }, knowledge: { domain: wolfpack }, usage: { enabled: true } }
```

Notes:
- Kinds and stages are set per workspace. Today's list is the default. `archived` and `graduated` stay fixed.
- Gates (graduate, archive, reassign) are owner by default. `none` skips the approval.
- **Sync:** one way, versioned, with `wolfpack workspace push`. The hub rejects stale revisions.
- **Conflicts:** the hub wins on roles and gates. The file wins on everything else.
- Today's AGENTS.md pointers become `standards:`. The standards files stay as they are. `packages/workspaces` becomes the git adapter.

## Adapters and capabilities

| Adapter | Capabilities |
|---|---|
| folder (default) | none |
| git | isolate, status, history |
| github | git plus review |

- With the folder adapter every capability is false. The git standard is skipped and the git panels are hidden.
- The hub stores only the workspace shape and its capabilities. No content, paths or branch names.
- Content, the adapter code (git, gh) and the per-conversation binding live on the client.
- Git status and branch graph become adapter calls on the client, hidden when the capability is missing.

## Threads and focus

- Focus is hard state in code. The model does not decide it.
- Focus is set per thread.
- Binding a work item switches focus silently. That is already an explicit choice.
- Contract: `current(conversationId)` returns `{ workId, workspace, kind, title, stage, partOf }` or null. `appendRecord(workId, lines, group?)` returns `{ appended }`.

### Home thread

The home thread is pack scope with a movable focus. Each observation is tagged to a workspace when it is extracted: from the current focus, else a classifier, else the inbox. Pack-level notes go to a pack scope. Subagents spawned from home must be given a workspace.

### Focus-switch card flow

1. After each owner message, a classifier scores the workspace.
2. When it is confident the context switched, code (not the model) raises a card: "Switch focus to <workspace>?" with [Switch] and [Stay].
3. Notes are tagged from the focus that was active when they were said. The classifier never files notes.
4. Notes from turns before the owner answers are held. The answer files them.
5. Guards (proposed): a confidence threshold plus 2 consecutive turns. After a Stay, no card for the same workspace for N turns. At most one card at a time.

## Memory filing

- Observations are tagged to a workspace at extraction time (see above).
- Wolves push tagged observations to the hub: `POST /v1/work/:id/observations`. Full text, capped. Untagged ones never leave the wolf's den.

## Graduation on the hub

The summary runs on the hub. The hub already has a model table, a librarian engine and an embedder.

- A new `graduation` model tier. The prompt lives on the hub. A workspace can override it.
- `POST /v1/work/:id/graduation/preview` returns `202 {jobId}`. Body `{flush:true}` makes the client drain the assignee's observation pool first. If the wolf is offline, it warns with the pending count.
- The hub refuses with `409 assignee_busy` while the assignee's live thread on that item is running. "Live" is derived from thread focus and presence (see `02-work-item.md` and `03-pack.md`).
- Route names are final in `06-contract.md`: `/graduation` is the job resource, and `/graduate` is dropped.
- The preview is a row with an expiry, stored on the hub.
- `POST …/confirm {previewId}` files the approval, or graduates directly if the gate is `none`.
- `GET …/graduation` is one status resource. `GET …/graduation/observations` reads the hub's store.
- The wolf's graduation routes are deleted.
- **Load:** the hub host is small (1 CPU, 30 s watchdog). Run graduation as a job, one at a time, on the curator's lane. Never hold the write queue during the model call: yield, time out, apply the result in one short write.
- **Cost:** a per-graduation cap (`maxCostUsd`). No monthly cap.

## Data model changes

- Workspace (hub): name, title, adapter {kind, config}, standards, roles, gates, created.
- WorkItem: `domain` becomes `workspace`. `boundBy` is dropped, and there is no holder: the assignee is the intended wolf, and the live wolf is derived from focus (see `02-work-item.md`). `nodeType` leaves the API. The body (plan, notes, Record) becomes a sub-resource. The log is capped.
- A new neutral `@wolfpack/work` package owns WorkItem, WorkEvent and Stage. kb, protocol and hubd import it. The wire uses the strict schema with no passthrough. Stage and kind values are strings, validated per workspace.

## Routes: old to new

One `/v1`, bearer auth, one `{error}` shape. `/v1/workapi` and X-API-Key are retired. The hub is the only ledger writer. Verbs stay only for claim, release, approve and reject.

| New | Replaces |
|---|---|
| GET/POST /v1/workspaces, GET/PATCH/DELETE /v1/workspaces/:ws | new |
| GET /v1/workspaces/:ws/work?kind&stage&graduated | GET /v1/work?domain, /wolves/:name/work, /workapi/work |
| POST /v1/workspaces/:ws/work | POST /v1/work, /workapi/work |
| GET /v1/work/:id | /workapi/work/:id |
| PATCH /v1/work/:id (single and batch) | PATCH /v1/work/:id, /workapi/work/:id |
| DELETE /v1/work/:id | same |
| GET/POST /v1/work/:id/record | record reads (hub and wolf), recordAppend op |
| PUT/DELETE /v1/work/:id/hold (assignee-only "start" and release; see `02-work-item.md`) | claim / unclaim |
| POST /v1/work/:id/graduation | graduate, workapi graduate, graduate-direct |
| GET /v1/work/:id/graduation | graduate/status |
| POST /v1/work/:id/graduation/preview, /confirm | wolf graduate/preview, /confirm |
| GET /v1/work/:id/graduation/observations | graduate/observations |
| POST /v1/work/:id/observations | new |
| GET/POST /v1/work/requests, GET /v1/work/requests/:rid | POST /v1/work/:id/requests, GET requests |
| POST /v1/work/requests/:rid/{approve,reject} | same |
| GET /v1/events?type=work.* | work.changed SSE, typed |

- The wolf-scoped `/wolves/:name/work*` routes disappear.
- Bind stays a thread route that sets Focus.
- PATCH batch stays (50 ops, all-or-nothing).

## CLI

```
wolfpack workspace  list | create | show | set-adapter | capabilities | push | delete
wolfpack work       list | show | create | edit | stage | note | move | link | delete
wolfpack work       claim | release | record | record-append
wolfpack work       graduate preview | confirm | status
wolfpack work       requests list | approve | reject
```

The `task_*` agent tools map one to one onto these commands.

## Events

Every event carries `{ id, workspace, at, by }`, plus:

| Event | Extra payload |
|---|---|
| thread.focus-changed | { threadId, workspace, itemId } |
| record-appended | { lines, group } |
| stage-changed | { from, to } |
| graduation-requested | { requestId, previewId } |
| graduated | { date, contributionIds } |

These replace `work.changed`, `work-request-changed` and `work-graduated`.

## One-release cutover

The only users are the owner and one friend, so there is no alias window and no special handling for pinned wolves.

1. Types: `@wolfpack/work` becomes the single source.
2. Hub internals: Focus, typed events, workspace shape (one per domain), the observation store, the graduation job. Additive, unused until cutover.
3. Hub routes: add the new group and delete the old ones, including `/v1/workapi`, in the same release.
4. Clients: the SDK, the console (91 proxy files) and wolfd move together.
5. CLI: the work and workspace groups. Re-point the `task_*` tools.
6. Release: one tag set, deployed in order: hubd, then workerd and wolfd, then the console.

Safety: keep a rollback tag and a ledger backup. Order: freeze, deploy the hub, upgrade the wolves, unfreeze. The hub sends `426 upgrade_required` to old clients.

## Decisions

1. A workspace maps 1:1 to a KB domain, plus an `area` field.
2. Graduation runs on the hub, not on a wolf.
3. Stages and kinds are per workspace, with today's list as default.
4. PATCH batch stays.
5. Approval gates are workspace settings, owner by default.
6. One-release cutover, no alias window.
7. Design order: workspaces first, then work item, and so on.
8. File and hub disagree: the hub wins on roles and gates, the file on the rest.
9. Observations sent to the hub: full text of tagged ones, capped.
10. Graduation cost: a per-graduation cap only.
11. Pinned wolves are not a concern for the cutover.
12. Wolves work in any workspace. The workspace is set per thread. Roles are permission only.
13. A wolf is a persona: one per machine by default, more allowed.
14. Use only "workspace" in new code, docs and the CLI. "Domain" only names a workspace's KB.
15. Focus is hard state in code. A classifier may raise a switch card; code, not the model, does the switch.
16. Notes from turns before a switch card is answered are held, then filed by the answer.
17. Workspace is settled as a draft. Next step is Work item.

## Open

- Switch-card guard values (threshold, N turns).
- Exact `task_*` tool schemas (unchecked).
