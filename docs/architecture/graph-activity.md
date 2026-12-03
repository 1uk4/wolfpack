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

To be filled in.

## As built: `POST /v1/activity` (task 8)

To be filled in.

## As built: `GET /v1/activity/history` (task 9)

To be filled in.

## As built: console Activity history page (task 10)

To be filled in.

## As built: CLI `graph` and `activity` (task 11)

To be filled in.

## As built: tests (task 12)

To be filled in.
