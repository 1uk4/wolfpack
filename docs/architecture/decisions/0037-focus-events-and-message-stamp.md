# 0037. Focus events, presence focus and the message stamp

Status: accepted (work-wolfpack-NnzbzAm, feature F13 task 5). Follows ADR 0036 and `docs/architecture/design/restructure/04-thread.md`.

## Decision

1. **Events.** The wolfd activity stream (`GET /v1/wolves/:name/activity`) gets two additive events beside `thread-updated`:
   `thread.focus-changed` with `data {threadId, focus: {workspace, itemId?, since(ms)} | null, previousItemId?}`, sent when `PUT` or `DELETE /v1/threads/:id/focus` changes the focus; and `thread.closed` with `data {threadId, reason, itemId?}`, sent once, from the single close path (`markClosed`). Close comes from the hub's graduation/archive event (`work-graduated`, closed-reason lookup) or the owner's `PATCH closed`, never from polling. Schemas: `ThreadFocusChangedDataSchema`, `ThreadClosedDataSchema` (protocol), contract-tested.
2. **Presence.** wolfd's `/healthz` thread rows (read by the workerd presence reporter) now carry `focus {workspace, itemId|null, since}` for busy threads and for idle threads that have one. The protocol and workerd already forward `PresenceThread.focus`; no workerd change. The hub keeps the last focus of a wolf whose report says offline with no threads.
3. **Message stamp (signed default 6) is not written into the entry.** Message entries are written by the pi-durable engine inside `conv.submit`; wolfd has no hook to attach metadata to them, and changing that is pi-durable internals. Instead wolfd puts the thread's focus (`workspace`, `itemId?`, `since`) in the turn context (`TurnContext.focus`, `@wolfpack/memory`) when a turn starts. A reader running inside the turn gets the focus the message was written under. The observer (F9c) reads `currentTurnContext().focus`, or `readFocusOfConversation` for a later read, and files with it. Memory extract and filing are unchanged.

## Consequences

- Observation capture that runs after the turn must take the focus from the turn context at write time, not re-read the focus file, or a focus change between write and capture mislabels the message.
- A per-entry transcript stamp needs an engine change; revisit with F9c.
