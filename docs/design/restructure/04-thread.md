# Step 4: Thread and session

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F13. See [14-plan.md](14-plan.md).

A thread is where a wolf talks and works. This step fixes what a thread is, how it lives and ends, what it is focused on, how new work found mid-build is filed, and how a remote client reaches it.

Read since the first draft: the session store is pi-durable's `<den>/session.sqlite` (`conversations` and `entries`, with no delete API), automatic compaction at a threshold exists, and the wolfd thread routes are known. Focus switching is new: none of it exists today (home focus is only a binding file). hubd has zero thread routes today: everything thread-side on the hub is new in F13 and F15.

## 1. Concepts

- **Thread:** the one addressable unit. Its scope is home, feature (an item), or child (of a parent thread). Today's fourth kind, `process`, stays outside this design: it is not a scope, has no retention bucket, and is left as it is.
- **Session merges into thread.** One thread id. The engine's conversation id stays internal. Today there are four ids: thread id, numeric conversation id, subagent id and owner task id. The conversation id also leaks today as the binding directory `<den>/conversations/<cid>/active-task.json`; that goes with the binding file (section 3).
- **Turn:** already in the API today (`turnStartedAt` on the thread summary, and `turn-start` and `turn-end` stream events with a `turnId` in `schemas.ts`). It stays; it is not a separate addressable unit.
- **Subagent:** a child thread. It gets its own summary type, because today's thread summary mixes in about 12 subagent-only fields.

## 2. Lifecycle

| Phase | What happens | What survives |
|---|---|---|
| open | Home always exists. A feature thread opens through `thread_open` (an owner card), then the workspace adapter makes the isolated work area. | thread record and session, on the machine that runs the wolf |
| run | turns, cards, steers | transcript, on that machine |
| compact | manual, or at the threshold | a summary in the session |
| idle | nothing | nothing |
| close | when the item graduates or is archived, or by the owner. Read-only. Reversible, except after graduation. | the closed reason |
| archive | new in F13: hides the thread from the list. It is a new operation beside today's remove (`DELETE /v1/threads/:id`, allowed only when the thread is closed), which stays. | the transcript |

The hub stores no transcripts and no thread records. Home never closes from idleness.

### Retention

The default is to never delete. The owner extracts key information from old transcripts. Retention is hide plus size reporting for now.
- Settings show the size of the session files, split by thread type: home, feature, subagent. There is no `process` bucket.
- Archiving hides a thread from the list and keeps its transcript.
- Deleting conversation rows is deferred to an engine task: pi-durable has no delete for `conversations` or `entries`. A per-type "delete after N days" setting waits for that task. Removing a thread leaves its rows today.

## 3. Focus

Focus is a workspace, plus an optional work item. It is not only an item.

State lives in wolfd and is mirrored to presence. The wolfd event is `thread.focus-changed`, new in F13 and added to the wolfd event set beside today's hyphenated names (`thread-updated`, `thread-status`, `card-pending`, `card-settled`, `resync`):

```yaml
focus: {workspace, itemId: null, since, source: owner|bind|card, cooldown: 0..5,
        held: [{at, text}],      # cap 20
        pending: {workspace, cardId}}
```

Rules:
- **Precedence.** One classifier card is pending at a time. The scope card (section 5) wins over the switch card: while any card is pending, no switch card is raised, and held notes are filed when it settles. F13 confirms this rule.
- **Switch card.** A classifier scores the workspace at the end of each home turn. After 2 confident turns for another workspace, with no card pending and cooldown 0, code raises "Switch focus to X?". From then on, notes are held.
- **Yes:** focus becomes X, and the held notes are filed to X.
- **Stay:** the held notes are filed to the old focus, and cooldown is set to 5.
- **Bind:** binding an item sets the workspace and item silently and resets the cooldown.
- **Classifier model:** the fast model, run after each home turn. The model is an editable setting.
- **Feature thread:** fixed to its item's workspace. It can bind only units under its item (see step 5).
- The live wolf of an item comes from presence and focus (steps 2 and 3). The "binding holder" lookup (`findBindingHolder`) goes away.
- **Exclusivity.** Focus is per thread and does not exclude anyone: two threads may focus the same item. The cross-conversation check moves to `PUT /v1/work/:id/hold`, which `work start` calls (assignee-only, no `boundBy`; see `02-work-item.md`). A thread that starts a unit takes the hold; focus alone does not.
- **Presence payload.** Presence carries `focus: {workspace, itemId, since}` next to `wolf.presence {state}` (new in F13, with the F12 presence fields). `held`, `pending` and `cooldown` stay in wolfd. An offline machine shows its last known focus with state offline.

## 4. Feature thread and work item

- A thread and its deliverable item match one to one. The thread id is derived from the item.
- Which items get a thread is decided by role, not by name: any item of the deliverable role (step 5).
- The thread closes on a hub event (graduated or archived), not by polling. Today the hub already pushes `work-request-changed` and `work-graduated` and polling is only the catch-up path. With `archived` a flag (step 5), the close comes from the `work.changed` event carrying the flag change; no separate archived event is added.
- Reopening is refused after graduation.

## 5. Work found mid-build

A feature thread works on its feature. A scope standard in the workspace (for example `standards/scope.md`) defines the workflow for new work found mid-build.

**Always a card.** Code raises it when the classifier sees off-scope work, or when the wolf proposes new work:
- **Add to this feature** (preselected). Planning often reveals new tasks. The feature's plan is updated in the same step.
- **File elsewhere:** the Inbox, or a feature the user picks.
- **Detour here:** work on it in this thread, bound to its own item, not the feature. The detour item is created under the feature, so the feature thread's bind rule still holds.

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
- Caps today are 3 per wolf (`subagents.maxRunning`) and 6 per host, shared through a slot directory across the wolfds on the host; a FIFO queue shows its position on the summary. Both stay as settings. The host cap has no pack field today: who owns it is open for F13 and F5.
- Results come back to the parent as a steer with a delivery id and a retry.

## 7. Routes and CLI

| Old | New |
|---|---|
| /v1/wolves/:name/threads, POST threads, /v1/threads/:id/* (today wolfd routes; hubd has none) | GET, POST /v1/threads?wolf=, GET, PATCH, DELETE /v1/threads/:id |
| settings (PUT today), close, reopen | PATCH /v1/threads/:id {tier, color, closed, auto settings} |
| (new) archive | POST /v1/threads/:id/archive (new beside the closed-only DELETE) |
| context | a field on GET |
| bind | PUT /v1/threads/:id/focus |
| compact, abort, submit, cards | kept, with children, ledger, workspace/status, attachments and diagrams |
| 24 console `/api/wolves/**/threads*` proxy files | dropped |

**CLI:** `wolfpack thread ls|open|show|send|focus|compact|close|reopen|archive|rm|children|card`

**Events:** the old work-item bound and unbound events (hub ledger events `work.bound` and `work.unbound`, folded into `boundBy`, not wire events) are ignored by the fold (`02-work-item.md`) and replaced by the wolfd thread event `thread.focus-changed {threadId, workspace, itemId}`. This also resolves the `bound / unbound` row left in `01-workspace.md`'s event table.

## 8. Remote client

- Thread ids resolve through the hub to the machine, using the pack's placement.
- Transcripts stream over the link, with paging and resume. Resume uses the `<boot>:<seq>` cursor (`13-console.md`, F15); the SDK thread watch moves to it from numeric ids in F13.
- Owner events such as "answered" are posted to the hub by the console in F13 (`12-activity.md`).
- No file paths on the wire. They become branch labels and attachment ids.
- An offline machine shows its threads as "offline", from presence.
- Closed state comes from the item on the hub.
- Thread ids today are `<wolf>/feature-<workItemId>`. The id scheme for initiative and standalone feature threads, and uniqueness across machines, is open for F15.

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

## Verified against code

Date: 2026-12-01. Report: `verify/04.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- `turn` is already in the API; the claim is fixed. `process` threads are named as out of scope, with no retention bucket.
- Archive is a new operation beside today's closed-only remove. Retention is hide plus per-type sizes; conversation delete waits for an engine task (pi-durable has no delete API).
- hubd has zero thread routes today; the hub side is new in F13 and F15. Subagent caps today (3 per wolf, 6 per host), the 24 console proxies and the `PUT` settings route are stated.
- Focus: `thread.focus-changed` goes onto the wolfd events, the presence payload is `focus {workspace, itemId, since}`, exclusivity moves to `/hold`, and switch-card versus scope-card precedence is a stated rule. Close-on-archive uses `work.changed`.
- Reconciled with 12 and 13: resume uses the `<boot>:<seq>` cursor, and the console posts owner "answered" events to the hub in F13.

Open for the build:
- Confirm the card precedence rule and the presence `focus` field shape with the F12 presence fields (F13).
- Who owns the per-host subagent cap, pack field or wolfd config (F13, F5).
- Thread id scheme for initiative and standalone feature threads, and uniqueness across machines (F15).
- Hub relay frame shape for transcript paging and resume (F15).
- Engine task to delete conversation rows, then per-type delete-after-N-days (after F13).
- Which thread's focus a shell command reads for the `--workspace` default in `07-cli.md` (F3, F13).
