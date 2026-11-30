# Step 4: Thread and session

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F13. See [14-plan.md](14-plan.md).

A thread is where a wolf talks and works. This step fixes what a thread is, how it lives and ends, what it is focused on, how new work found mid-build is filed, and how a remote client reaches it.

Not read yet: the session database schema, compaction internals, the console thread API, and most of the thread and server code. Focus switching is new: none of it exists today (home focus is only a binding file).

## 1. Concepts

- **Thread:** the one addressable unit. Its scope is home, feature (an item), or child (of a parent thread).
- **Session merges into thread.** One thread id. The engine's conversation id stays internal. Today there are four ids: thread id, numeric conversation id, subagent id and owner task id.
- **Turn:** an engine concept only. It is not in the API.
- **Subagent:** a child thread. It gets its own summary type, because today's thread summary mixes in about 12 subagent-only fields.

## 2. Lifecycle

| Phase | What happens | What survives |
|---|---|---|
| open | Home always exists. A feature thread opens through `thread_open` (an owner card), then the workspace adapter makes the isolated work area. | thread record and session, on the machine that runs the wolf |
| run | turns, cards, steers | transcript, on that machine |
| compact | manual, or at the threshold | a summary in the session |
| idle | nothing | nothing |
| close | when the item graduates or is archived, or by the owner. Read-only. Reversible, except after graduation. | the closed reason |
| archive | removes the thread from the list | the transcript, unless a retention setting says otherwise |

The hub stores no transcripts and no thread records. Home never closes from idleness.

### Retention

The default is to never delete. The owner extracts key information from old transcripts.
- Settings show the size of the session files, split by thread type: home, feature, subagent.
- Each type has its own optional setting: keep forever (the default) or delete after a number of days.
- Archiving hides a thread from the list but keeps its transcript, unless the user set a retention.

## 3. Focus

Focus is a workspace, plus an optional work item. It is not only an item.

State lives in wolfd and is mirrored to presence:

```yaml
focus: {workspace, itemId: null, since, source: owner|bind|card, cooldown: 0..5,
        held: [{at, text}],      # cap 20
        pending: {workspace, cardId}}
```

Rules:
- **Switch card.** A classifier scores the workspace at the end of each home turn. After 2 confident turns for another workspace, with no card pending and cooldown 0, code raises "Switch focus to X?". From then on, notes are held.
- **Yes:** focus becomes X, and the held notes are filed to X.
- **Stay:** the held notes are filed to the old focus, and cooldown is set to 5.
- **Bind:** binding an item sets the workspace and item silently and resets the cooldown.
- **Classifier model:** the fast model, run after each home turn. The model is an editable setting.
- **Feature thread:** fixed to its item's workspace. It can bind only units under its item (see step 5).
- The live wolf of an item comes from presence and focus (steps 2 and 3). The "binding holder" lookup goes away.

## 4. Feature thread and work item

- A thread and its deliverable item match one to one. The thread id is derived from the item.
- Which items get a thread is decided by role, not by name: any item of the deliverable role (step 5).
- The thread closes on a hub event (graduated or archived), not by polling.
- Reopening is refused after graduation.

## 5. Work found mid-build

A feature thread works on its feature. A scope standard in the workspace (for example `standards/scope.md`) defines the workflow for new work found mid-build.

**Always a card.** Code raises it when the classifier sees off-scope work, or when the wolf proposes new work:
- **Add to this feature** (preselected). Planning often reveals new tasks. The feature's plan is updated in the same step.
- **File elsewhere:** the Inbox, or a feature the user picks.
- **Detour here:** work on it in this thread, bound to its own item, not the feature.

**Auto options** live in the thread settings. Every one is off by default.
- **Auto-file new work**, one setting with a target: this feature, the Inbox, or ask.
- **Auto-detour.**
- **Auto-ship.**
- **Auto-graduate.**

No growth warnings. Features are malleable. The standard is to keep the feature's scope up to date.

### Templates

Item formats are templates, visible and editable. The defaults are approved:
- **Feature:** Goal, Scope in and out, Plan (ordered tasks with ids), Decisions, Open questions, Scope changes (written automatically).
- **Task:** Goal and done-when, Context (a fresh agent can start cold), Plan, How checked, Record (live).

They live in `.wolfpack/templates/<kind>.md`, are referenced from `workspace.yaml`, and are shown with their prompts and editable in Settings.

## 6. Subagents

- Depth 1. Spawn tools are blocked in the child.
- A workspace is required when spawning from home. Today the working directory is silently defaulted.
- Caps are per wolf and per machine (settings), with a FIFO queue.
- Results come back to the parent as a steer with a delivery id and a retry.

## 7. Routes and CLI

| Old | New |
|---|---|
| /v1/wolves/:name/threads, POST threads, /v1/threads/:id/* | GET, POST /v1/threads?wolf=, GET, PATCH, DELETE /v1/threads/:id |
| settings, close, reopen | PATCH /v1/threads/:id {tier, color, closed, auto settings} |
| context | a field on GET |
| bind | PUT /v1/threads/:id/focus |
| compact, abort, submit, cards | kept |
| about 20 console `/api/wolves/:name/threads/:slug` proxies | dropped |

**CLI:** `wolfpack thread ls|open|show|send|focus|compact|close|reopen|rm|children`

**Events:** the old work-item bound and unbound event becomes the thread event `thread.focus-changed {threadId, workspace, itemId}`. This also resolves the `bound / unbound` row left in `01-workspace.md`'s event table.

## 8. Remote client

- Thread ids resolve through the hub to the machine, using the pack's placement.
- Transcripts stream over the link, with paging and resume.
- No file paths on the wire. They become branch labels and attachment ids.
- An offline machine shows its threads as "offline", from presence.
- Closed state comes from the item on the hub.

## 9. Broken today

1. Two thread address schemes: `/v1/threads/:id` and the console's `/threads/:slug`.
2. Focus is stored twice: in the binding file and on the summary.
3. Bindable kinds are hardcoded.
4. Closed state is found by polling.
5. Removing a thread leaves its conversation rows.
6. Home is a special case: the registry holds features only, and home has its own settings file.
7. The feature lookup parses the workspace name with a regex and reads the Work API through environment variables.
8. The compaction marker is a fake empty assistant message.
9. `thread_open` checks the wolf's domains. It should check workspace roles.

## 10. Decisions

Settled by the owner on 2026-11-30:
1. Session merges into thread. Home never idle-closes.
2. Retention defaults to never delete. Settings show sizes per thread type and offer per-type retention.
3. Core principle: visibility first. No default hides or deletes. Show sizes and costs, and offer the action.
4. The classifier is the fast model, editable.
5. The scope rule stays. New work always gets a card. Every auto option is off by default.
6. Auto-add and auto-file are one setting, "auto-file new work", with a target. Auto-detour stays separate.
7. The default templates are approved, and are editable files.
8. Feature threads open for any deliverable-role item.
9. Held notes on Stay go to the old focus.
