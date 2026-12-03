# 0039: Usage rows resolve to a thread through a persisted conversation map

Status: accepted (work-wolfpack-poM3Iiu F13-10)

## Context

Usage rows name the engine conversation (`session: conv-<id>`). A thread has its own id on the wire (`<wolf>/<kind>-<item>`), and no route or file may expose the conversation id (F13-2). `thread` exists on `UsageEvent` but was never set. The ledger is append-only (ADR 0018), so old rows cannot be rewritten.

## Decision

- **Persisted map.** wolfd keeps `<den>/factory/conv-threads.json`, `{"conv-3": "alpha/feature-X"}`, written atomically. It is updated at each turn end (the thread of that conversation is recorded), and rewritten from home plus the saved threads at wolfd start. The start-up rewrite drops conversations of removed threads, so their rows stay unthreaded; an unknown or unreadable map is not an error, every row simply stays unthreaded.
- **Read-time resolution.** `resolveThreads(events, mapFor)` in `@wolfpack/usage` fills `thread` on events a reader holds in memory; rows that already carry `thread` keep it. Conversation ids are per wolf, so the map is chosen by the row's `wolf`. The ledger bytes are never touched.
- **New rows.** The turn-boundary snapshot carries `thread`, and `apply` fills it like `item`, so rows ingested later are stamped without the map.
- **Reads.** `aggregate` groups by `thread` (`--by thread`, key `(none)` when unset) and filters by `thread`; `wolfpack usage --thread <id>`.
- **Hub: out of scope.** Hub summaries are content-free (ADR 0019): grouped by day, machine, wolf, workspace, step, item and model. Adding `thread` would change the posted summary contract and its dedupe key, for a dimension the hub can already approximate with `item` (a feature thread is one item). `USAGE_GROUP_BYS` is unchanged; thread grouping and filtering are local-ledger reads only. Revisit if the hub needs per-thread totals across machines.

## Consequences

- A conversation that never finished a turn and is removed before the next wolfd start may keep a map entry until that start; it has no rows.
- Home rows from before this change resolve to `<wolf>/home` once wolfd has started with it.
