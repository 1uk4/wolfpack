# 0019. The daily usage summary is posted by workerd, with the machine token

Status: accepted (F10-5, `work-wolfpack-Q0Niqc5`). Deviates from 10-usage.md section 5, which has wolfd post the summary. 10 is frozen; this record wins.

## Context

Doc 10 section 5 says wolfd ingests after each turn and then posts the daily summary to `POST /v1/usage`. Two facts break that:

- A wolf token is not allowed to post usage. Only the owner, a device token, or a machine token whose host id equals `body.machine` may.
- Several wolfds share one machine ledger, and a post replaces the machine's whole day. Two wolfds each posting their own wolf would erase each other's rows.

## Decision

- wolfd still ingests after each turn into the machine ledger. It is the only process that reads the legacy sources (pi sessions, the mirrored store); `wolfpack usage ingest` and the CLI's ingest-before-report are removed.
- The poster runs in workerd (one per machine, machine token). At start and then every hour it summarises the whole machine ledger (all wolves; rows stamped with this machine, or unstamped) by UTC day and posts each day with the SDK (`usage.record`). The summariser is the pure `summarizeEvents` in `@wolfpack/usage`, shared with hubd's all-local read.
- One post per machine and day replaces the previous one. A past day is posted once and again only when its summary changed (a late ingest or a backfill); today is re-posted every tick. Posted days are remembered in `<workerd data dir>/usage-posted.json`.
- A failed post is logged and retried at the next tick; it never fails workerd.
- Switch: `usage.hubSummaries` per machine, default on. It now lives in pack.yaml `machines.<id>.usage.hubSummaries` (F5 landed; the `WOLFPACK_USAGE_HUB_SUMMARIES` env stopgap is gone) and the poster reads it from `GET /v1/pack` every tick. Off sends nothing.
- Each hourly pass reads the whole ledger (there is no incremental read) and uses a per-day digest as change detection: a past day is re-posted only when its summary changed. Each hub post and `stop()` are bounded by a 10 s timeout, so an unreachable hub delays neither the next tick nor shutdown.
- The ledger directory is `WOLFPACK_USAGE_DIR`, else `~/.wolfpack/usage`, for wolfd, workerd and the CLI.

## Consequences

- No wolf token ever needs a usage permission.
- If a wolfd runs on a machine without a workerd, its usage stays local until one is paired.
- Moving the post out of wolfd means a post may trail a turn by up to an hour; the hub is a daily roll-up, not a live meter.

## Addendum

- Backfill: wolfd's ingester also runs the legacy readers (pi sessions, mirrored stores), filtered to its own wolf, at start and then at most hourly. Per turn it stays den-only.
- All-local: `wolfpack hub service install` writes HUBD_LOCAL_LEDGER_DIR (defaultLedgerDir()) and HUBD_LOCAL_MACHINE (machineId()) into the launchd plist or systemd unit.
