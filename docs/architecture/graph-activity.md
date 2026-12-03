# Graph and Activity

Status: stub, opened by F11 (`work-wolfpack-wj8jsEO`). F11's tasks fill in the "as built" sections as they land; task 12 turns the page into as built.

This page will describe, as built, the live systems graph (`GET /v1/graph`, `@wolfpack/graph`, `wolfpack graph`) and the persisted Activity history (`ledger/activity.jsonl`, `GET /v1/activity/history`, `wolfpack activity`, the console history page). The design lives in the restructure docs, which are frozen:

- [11. Live systems graph](../design/restructure/11-graph.md): the snapshot and its cache, live fields, thread nodes, node ids.
- [12. Activity](../design/restructure/12-activity.md): the record, the persisted verbs, the merged reader, retention and visibility.

Related as-built pages: [contract.md](contract.md) (routes, errors, events), [pack.md](pack.md) (presence, link frames), [workerd.md](workerd.md) (outbox), [sdk.md](sdk.md). Decisions: 0050 to 0054 in [decisions/](decisions/).

## As built: contract (task 2, `work-wolfpack-MfQN0Ui`)

To be filled in: `packages/protocol/src/graph.ts`, `activity-record.ts`, the thread presence fields in `presence.ts`, the `activity.*` and `graph.*` event payloads.

## As built: messages-waiting emitter (task 3)

To be filled in.

## As built: `@wolfpack/graph` (task 4)

To be filled in.

## As built: `GET /v1/graph` (task 5)

To be filled in.

## As built: the live overlay (task 6)

To be filled in.

## As built: activity store and merged reader (task 7)

Built (`work-wolfpack-vZRXUDF`; `packages/hubd/src/activity/store.ts`, `history.ts`).

- **Files.** `<dataDir>/ledger/activity-YYYY-MM.jsonl` (`activityLedgerFile` in `@wolfpack/kb/shared`, beside the work and KB ledger paths). One `ActivityRecord` per line, append only, never deleted. The month is the UTC month of the hub clock at append, not the record's `ts`, so a record replayed after an outage still lands in a file the start-up scan covers.
- **Store.** `createActivityStore({dataDir, now?, recentMax?, tailRows?})`: `append(record)` returns `stored`, `duplicate` (same `id`) or `invalid` (not a persisted verb or not an `ActivityRecord`); the write is synchronous. `readAll()`, `sizeBytes()` (total bytes, for a Pack health row; no Pack health size-row mechanism exists yet, so it is not wired).
- **Reader.** `createActivityHistory({roots, store, workspaceOf, workDomainOf?, entryDomainOf?, workRows?}).read(query)` merges activity, work-ledger and KB-ledger rows, newest first by (ts, id). Query: `workspaces` (set; an empty set matches nothing), `verb`, `actor` (wolf name, else actor kind), `target` ({kind?, id}), `since`/`until` (epoch ms, inclusive), `limit` (default 50, max 200), `cursor` (opaque). Result `{rows, nextCursor?}`. The work and KB ledgers carry no workspace stamp: `workspace` and `domain` are resolved at read time through the resolvers. An unreadable ledger contributes nothing. KB rows are `kb.entry_written`, `kb.entry_retired`, `kb.entry_managed`; work rows use the work event type as verb and the event's `by` as actor.

## As built: `POST /v1/activity` (task 8)

Built (`work-wolfpack-fvy3F6b`; `activity/ingest.ts`, `derive.ts`, `server.ts`).

- A persisted verb (`ACTIVITY_PERSISTED_VERBS`) is appended to the store before it is published; a crash between the two leaves the row on disk. If the disk write fails the error is logged and the event is still shown live. Active/idle flips, KB reads and the other non-persisted verbs only publish.
- Dedupe is on the record `id` (the outbox sender also sends it as `Idempotency-Key`). The store holds a bounded set of recent ids, rebuilt on start from the last rows of the current and previous month's files. A replayed id is stored once and not published a second time; it still counts as accepted, so the sender stops retrying. Settings (hub options): `activityRecentIds` (default 20000), `activityTailRows` (default 5000). Nothing new is switchable: persistence is always on, and the throttle and counted drops are unchanged.
- `curate-start` and `curate-done` from the hub curator are appended by the deriver (`onSweep`) before they are queued for fan-out. Work-derived `contribution`/`shipped` and `kb-write` are not persisted: the work and KB ledgers cover them.
- The real-hub dedupe test in `packages/workerd/src/activity-feed.test.ts` is live.

## As built: hub events `activity.recorded` and `graph.changed` (`work-wolfpack-fvy3F6b`)

- **`activity.recorded`.** Published on `/v1/events` right after a persisted activity record is newly appended (`POST /v1/activity` and the hub-derived `curate-start`/`curate-done`). Payload `{recordId, verb, workspace?}` (the record's domain); the envelope carries the same workspace. A replayed id, a non-persisted verb or a failed disk write publishes nothing.
- **`graph.changed`.** Payload `{kinds, revision}`; `revision` is a per-boot counter. Emitted on a KB commit (`kb-domain`, `kb-entry`) and on every pack registry write, which also bumps `pack.revision` (`machine`, `wolf`, `workspace`: new or retired wolf or host, shape change). Never on presence or liveness flips. Coalesced per kind: the first change goes out at once, later ones inside the window merge into one trailing event. Setting: hub option `graphEventCoalesceMs` (default 1000).
- **Scope.** Owner and device tokens get both; wolf and machine scopes do not (their allowed groups omit `activity` and `graph`).

## As built: `GET /v1/activity/history` (task 9)

Built (`work-wolfpack-qzIQfSc`; `server.ts` case `hubActivityHistory`, `routes.ts`, `activity-record.ts`, `packages/client`).

- **Route.** `GET /v1/activity/history`, response `{rows, nextCursor?}` (`ActivityHistoryPageSchema`; rows are the merged reader's rows). Query (strict, unknown keys are a 400): `verb`, `actor` (wolf name, else actor kind), `targetKind`, `targetId`, `workspace`, `since` / `until` (epoch ms, inclusive), `limit`, `cursor`. Newest first.
- **Visibility.** Owner and device tokens see every row, including rows with no workspace. A worker token sees only rows whose workspace is one of the KB domains its host's active wolves subscribe to (`readableKbDomains`). A `workspace` filter the caller cannot read answers `200 {rows: []}`, byte for byte what a workspace that does not exist answers, so there is nothing to probe. The scope policy lists the route as handler-checked (the handler decides).
- **`workspaceOf(domain)`.** A KB domain id IS its workspace id: pack.yaml `workspaces` is keyed by name and generates `domains.yaml`. The resolver returns the domain when the pack still lists it, else nothing (a retired domain's old rows have no workspace and show to owners only). Work rows keep reading the work ledger directly.
- **Limits.** Hub options `activityHistoryLimit` (default page size, 50) and `activityHistoryMaxLimit` (largest page, 200).
- **SDK.** `getActivityHistory(query?)` returns `ActivityHistoryPage`; `postActivity(batch, {idempotencyKey?, timeoutMs?})` returns `{status, ok, accepted?, dropped?}` and returns, rather than throws, on 401, 403 and 404. The wolfd activity publisher uses `postActivity`; the raw-fetch row of decision 0001 is retired.
- **`/v1/kb/activity` is unchanged.** Its answer is the curator dashboard (lane, sweep state, decisions per domain), not a row list, so it does not read the merged reader and a worker token still gets 403.

## As built: console Activity history page (task 10)

To be filled in.

## As built: CLI `graph` and `activity` (task 11)

To be filled in.

## As built: tests (task 12)

To be filled in.
