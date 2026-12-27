# 0036. Focus replaces the binding file and the holder lookup

Status: accepted (work-wolfpack-uvJWEqO, feature F13 task 4). Supersedes [0040](0040-focus-fallback-until-f13.md) (its binding-file fallback). Follows the thread doc (`docs/architecture/thread.md`) and ADR 0035.

## Decision

1. **One record of what a thread works on.** A thread's focus `{workspace, itemId?, featureId?, since}` is kept per thread by wolfd, keyed by thread id, at `<den>/wolfd/focus/<url-encoded thread id>.json`. The file is `{focus?, ended?, closed?}` and is written atomically (temp file and rename). The old per-conversation `factory/conversations/<cid>/active-task.json`, `binding-file.ts`, `wolfd/bind.ts`, `findBindingHolder`, `findHolder` and the held-by-another-conversation refusals are gone. No reader falls back to the old file, and nothing migrates it (the old per-wolf `tasks/active.json` migration is dropped with it).
2. **Engine conversation to thread.** The memory extension still runs per engine conversation. It finds the thread through the existing conversation-to-thread map (ADR 0039, `<den>/factory/conv-threads.json`), and falls back to `conv-<cid>` for a conversation with no thread. wolfd records the pair when it creates a thread's runtime.
3. **Notices live with the focus.** The one-shot "your item is complete" notice (`ended`) and the feature-closed marker wolfd reads to close a graduated feature thread (`closed`) are fields in the same per-thread file. Focusing a thread drops a stale `ended` notice. The per-conversation auto-ship setting is not a binding and keeps its own file (`thread-settings.json`).
4. **Focus excludes nobody.** Two threads may focus one item. The only exclusivity is the hub's `PUT /v1/work/:id/hold` (ADR 0068, assignee-only start), which `task_claim` takes when a thread starts a unit. A second start by a wolf that is not the assignee is refused by the hold (`hubd-hold.test.ts`). The hub ledger keeps its `work.bound` / `work.unbound` types and `boundBy` field untouched (F7 contracts); nothing reads `boundBy` for exclusivity any more.
5. **Routes.** New in wolfd: `GET|PUT|DELETE /v1/threads/:id/focus` (`PUT` body `{workspace?, itemId?}`, at least one; answers `{workspace, itemId}`, both null for none) and `PATCH /v1/threads/:id` (`{tier?, autoShip?, color?, closed?}`, at least one; answers the thread summary). Removed: `PUT /v1/threads/:id/settings`, `POST /v1/threads/:id/close`, `POST /v1/threads/:id/reopen`, `POST /v1/threads/:id/bind`. `GET /v1/threads/:id/settings` stays. `PATCH` validates everything before its first write; close is idempotent; reopen is refused `thread_graduated` when the item graduated or is archived.
6. **Focus rules** (carried over from bind): a task, issue or spike can be focused; a feature thread may focus its own feature and tasks of it only; archived or graduated items and closed threads are refused (`thread_closed` 409); a workspace alone may be focused by a thread that is not a feature thread.
7. **Client.** `packages/client` calls `PATCH /v1/threads/:id` and the focus routes natively; the shim's multi-call `PATCH` and the `unavailable("F13")` focus entries are gone. The console's `/api/threads/:id/{settings,close,reopen,bind}` routes keep their paths and answer as before, and call the new client methods. `patchThread` is on the direct-path allow-list for a `{closed}`-only body, so close and reopen still work with the hub down (as `closeThread`/`reopenThread` did); a PATCH with settings, and the focus routes, go through the hub. `archiveThread` is a device write route (`DEVICE_WRITE_ROUTES`) like `patchThread`, so a paired phone can archive.

## Upgrade and subagents

- **Upgrade.** The old binding file is not read, so at start wolfd gives every open saved feature thread without a focus file a focus on its feature (workspace = the domain part of `work-<domain>-<id>`); a closed thread gets none.
- **Subagent focus.** wolfd does not record subagent conversations in the conversation-to-thread map (ids are random per spawn). A subagent that focuses an item writes under its own `conv-<cid>` key, which is unique per conversation and never shared with its parent.

## Left for later tasks

- ~~`thread.focus-changed` events and the focus in the presence report (task 5).~~ Done, see ADR 0037: wolfd emits `thread.focus-changed` and `thread.closed`, and focus rides the presence rows.
- The `--workspace` default for shell commands and per-message stamping (task 8): memory capture still tags observations from the focus read at that time; no stamp hook was added.
