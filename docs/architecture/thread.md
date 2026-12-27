# Threads and focus

Status: **built** (F13, wolfd threads and focus). This page describes what wolfd does now. The console UI for the new cards and settings is F17; the hub relay for threads is built, see [hub-relay.md](hub-relay.md).

Design and plan:


Decisions: [0035](decisions/0035-one-threads-route-set.md) routes and ids, [0036](decisions/0036-focus-replaces-the-binding-file.md) focus, [0037](decisions/0037-focus-events-and-message-stamp.md) events, presence, stamp, archive and cursor, [0038](decisions/0038-subagent-summary-type-and-spawn-rules.md) subagents and cards, [0039](decisions/0039-usage-conversation-thread-map.md) usage lookup.

## Routes and ids

- One route set, `/v1/threads/*`. List and open are `GET|POST /v1/threads?wolf=<name>`; the old `/v1/wolves/:name/threads` routes answer 404.
- A thread has one id: `<wolf>/home`, `<wolf>/feature-<itemId>`, `<wolf>/sub-<uuid8>`. It holds a `/`, so it is one URL-encoded path segment (`alpha%2Fhome`). The engine's `conv-<id>` stays inside wolfd and is on no route, file name or event.
- `PATCH /v1/threads/:id` changes `{tier, autoShip, color, closed}` in one call and validates before its first write. `/settings` writes, `/close`, `/reopen` and `/bind` are gone; `GET /v1/threads/:id/settings` stays.
- `POST /v1/threads/:id/archive` archives a thread; `GET /v1/wolves/:name/session-sizes` reports session size per thread type.

## Focus

A thread's focus is `{workspace, itemId?, featureId?, since}`, kept per thread at `<den>/wolfd/focus/<encoded id>.json` (with the `ended` and `closed` notices). `GET|PUT|DELETE /v1/threads/:id/focus` read, set and clear it. It replaces the binding file and the holder lookup: two threads may focus one item, and the only exclusivity is the hub's assignee-only hold (taken by `task_claim`).

## Events and presence

The wolf activity stream carries `thread.focus-changed {threadId, focus|null, previousItemId?}` and `thread.closed {threadId, reason, itemId?}` (once, from the single close path). Health thread rows carry `focus`, which workerd forwards as presence focus. A `work.archived` event from the hub closes the feature thread with an archive reason.

## Prompt rules

At each turn wolfd refreshes the thread's workspace instructions and composes the context: the wolf identity file, then the hub instructions (replacing the workspace-root `AGENTS.md`; nested ones still load), labelled `Workspace instructions (<ws>, r<revision>)` (`packages/wolfd/src/wolfd/context/context.ts`). Thread cwd is the workspace folder for a folder workspace. See [instructions.md](instructions.md).

## Cursor

Thread stream SSE ids are `<boot>:<seq>`. A `Last-Event-ID` or `?from=` from another boot, or a malformed one, opens with a `snapshot` instead of replaying. The SDK `watch` stores the last frame id and sends it on reconnect.

## Cards and the classifier

After each turn of a thread with a focus, a fast-tier classifier says stay or switch. A switch raises a switch card (after 2 confident turns, with a 5-turn cooldown after Stay); anything else raises no card and the thread just works on it. One classifier card is pending per thread; the owner's messages are held while it is. Settings: `focusClassifier` (default on) and `focusClassifierModel` in `home-settings.json`; the prompt is `focus-classifier-prompt.md`.

A wolf message waiting for the owner is also a card on the sender's home thread, drawn as a row. It survives owner messages and turns, and only the hub decides it ([0125](decisions/0125-wolf-to-wolf-messages.md)).

A hand-off asked by `thread_open` is the same kind of row, decided by wolfd and kept in `handoff-rows.json` (same decision).

## Subagents

`SubagentSummary` (a `ThreadSummary` plus `parentThreadId` and the run fields) is what `/children` returns. Depth is 1: a child cannot spawn. Spawning from home needs a workspace (a `cwd`, a profile cwd or a focus). Caps (per wolf 3, per host 6) are read-only in wolf settings (`subagentCaps`). wolfd sets `WOLFPACK_THREAD_ID` in agent shells; the CLI defaults `--workspace` to it.

## Usage lookup

wolfd keeps `<den>/factory/conv-threads.json`. `resolveThreads` in `@wolfpack/usage` fills `thread` on old `conv-<id>` rows at read time; new rows are stamped. `wolfpack usage --by thread` and `--thread <id>` read the local ledger.

## Known limits

- Held notes and the pending classifier card live in memory only; a wolfd restart drops them.
- The per-message focus stamp is `TurnContext.focus`, not a field written into each transcript entry (the engine writes entries; revisit with F9c).
- Hub usage has no thread dimension (summaries stay content-free, ADR 0019).
- The console UI for the new cards and settings is F17; cross-wolf thread lists and the cursor over the relay are in [hub-relay.md](hub-relay.md).

## Design decisions

These are the design decisions as built. Where a decision record in [decisions](decisions/) says otherwise, the record wins.

### Thread

- Session merges into thread. Home never idle-closes.
- Core principle: visibility first. No default hides or deletes.
- The classifier is the fast model, editable.
- The scope rule stays. New work always gets a card. Every auto option is off by default.
- The default templates are approved, and are editable files.
- Feature threads open for any deliverable-role item.
- Held notes on Stay go to the old focus.

### Planned

- Retention defaults to never delete; settings will show sizes per thread type and offer per-type retention (no retention setting exists yet).
