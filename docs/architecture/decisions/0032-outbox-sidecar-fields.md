# 0032: The outbox item is the F1c shape, with workerd sidecar fields beside it

Status: accepted (work-wolfpack-VSkv97Y, F12 task 5)

## Context

reliability.md ("Divergence from the F1c shapes") says workerd keeps a local outbox item until F12 swaps it for `OutboxItemSchema`. That schema is strict: `{id, type, enqueuedAt, seq, method, path, ifMatch?, body}`. workerd also needs per-item data that is not on the wire: the producing `wolf` (the contribution lane sends it on the worker link) and the replay bookkeeping (`attempts`, `lastError`, `nextAttemptAt`, `held`).

## Decision

- The queued item is exactly the F1c shape. `id` is the Idempotency-Key; order is `seq` (a per-machine counter), so the old `order`, `idempotencyKey`, `queuedAt` and `wolf`-as-contract-field are gone.
- The five workerd fields live in the same file beside the contract item. They are stripped before the contract schema validates the file, so a file is valid exactly when the contract says it is; they are never sent to the hub.
- `enqueue` runs the contract schema before writing. Settings and secrets have no `type`, and each type is pinned to its own route family, so they are refused (`OutboxError` code `refused`) and nothing reaches disk.
- Files written before this change are migrated on load: legacy paths move to `/v1` (`/contributions`, `/work/...`, `/v1/workapi/work/...`), a Record `PATCH {op: recordAppend, lines}` becomes `POST /v1/work/:id/record {lines}`, and the old `idempotencyKey` becomes the `id` (the hub may already know it). A file with no faithful mapping (for example a Record append with a `group`) moves untouched to `legacy/`; nothing is dropped. Held items under `conflicts/` are migrated in place with the hub's answer kept.
- A 409 or 412 whose body is a pending card (`code` `conflict` or `precondition_failed`, `details.status` `pending`) keeps the item held and re-sends it with the same key until the owner decides. Any other 409/412 sets the item aside once and never re-sends it. There is no last-write-wins.

## Routing table: contract path stored, served route sent

The stored item keeps its contract path (`/v1/work/:id`, `/v1/work/:id/record`). `outbox-routes.ts` holds one data-driven table that maps (type, method, stored path) to the route the hub serves today, applied in `httpOutboxSender` at send time. The outbox must keep working against the live hub until F18, and the legacy work proxy is the only route with the needs-you card on a stale `If-Match` and the Idempotency-Key dedupe.

| Type | Stored (contract) | Sent today |
|---|---|---|
| work | `POST /v1/work` | `POST /v1/workapi/work` |
| work | `PATCH /v1/work/:id` | `PATCH /v1/workapi/work/:id`, same body |
| record | `POST /v1/work/:id/record {lines}` | `PATCH /v1/workapi/work/:id {op: "recordAppend", lines}`; each line gets `at` (enqueue time), `src` (the wolf) and `ids` (`[work id]`) unless it already has them |
| activity | `POST /v1/activity` | as stored |
| contribution | `POST /v1/contributions` | worker link, as stored |

Not mapped (no legacy equivalent, sent as stored, refused by the hub today): `DELETE /v1/work/:id`, `PUT` and `DELETE /v1/work/:id/hold`, batch `PATCH /v1/work`. Flipping an op to `/v1` later is deleting its row.

## Hub follow-ups (F5/F7)

Found while doing this; the hub is not changed here (legacy acceptance stays until F18):

1. `/v1/work/:id` answers a stale `If-Match` with 409 and raises no needs-you card; the card exists only on `/v1/workapi`.
2. `PATCH /v1/work` (batch) and `POST /v1/work/:id/record` answer "method not allowed".
3. A single `PATCH /v1/work/:id` is not deduped by Idempotency-Key: a lost ack makes the replay a 409, not the first answer.

When the hub closes these, delete the matching rows of the routing table.

## Activity lane (work-wolfpack-XtkCZpn, F12 task 6)

Deviation from 12-activity.md ("wolf-side emitters route through the outbox"): there is no wolfd-to-workerd call channel for activity, so the channel is a file lane, as for contributions (`feed.ts`).

- wolfd with `WOLFPACK_ACTIVITY_LANE` set writes each durable event as `<id>.json` (temp file, rename) in `<kbOps>/activity/<wolf>/`. Live-only verbs (`thread-active`, `thread-idle`, `kb-read`, `wolf-online`, `wolf-offline`, `owner-viewing`) still post directly: they are stale after an outage. A failed lane write falls back to the direct post. Unset (default): nothing changes.
- One switch: when it is on, the supervisor sets `WOLFPACK_ACTIVITY_LANE=<kbOps>/activity/<wolf>` in each wolfd's spawn env (`Supervisor` option `activityLaneRoot`); when off, it adds nothing.
- workerd with `WORKERD_ACTIVITY_FEED=1` (or `activityFeed: true`) scans the lanes of its wolves and queues an `activity` item per file: `id` is the client-generated `ActivityEvent.id`, body `{v:1, events:[event]}`, sent as stored to `POST /v1/activity`. The file is removed only after the enqueue; a leftover file re-enqueues the same id, which the outbox absorbs.
- One event per item, since the stable id is the dedupe key. `pack` stays empty on the wire (the hub fills it from the token); workerd validates with a stand-in.
- The hub dedupes by event id only after F11; until then a replay after a lost ack can store a duplicate. The real-hub test is skipped with that reason.
