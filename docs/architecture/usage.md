# Usage

Status: as built after F10 (`work-wolfpack-rmNUyKf`). F10-11 and F17 update it.

This page describes how usage recording is built: the usage event, turn-boundary stamping, prices, ingest, the hub summaries and the `/v1/usage` routes. It is the as-built view.

Where the code deviates from the design decisions below, the reason is recorded in `docs/architecture/decisions/`: [0018](decisions/0018-usage-machine-stamp.md) (turn-boundary stamping, machine id) and [0019](decisions/0019-usage-summary-poster.md) (the summary is posted by workerd, not wolfd).

## Event

`@wolfpack/usage` (`packages/usage`) owns the event. One `UsageEvent` is one model call, from any source (`engine`, `pi`, `durable`). Fields:

- identity and time: `id` (set when the event enters the ledger), `ts`, `wolf`, `source`, `session`, `use` (`main`, `subagent`, `step:<engine step>`).
- model: `provider`, `billing` (`api`, `subscription` for a plug-in that brings its own credentials, or the provider id when unknown), `model`.
- tokens: `input`, `output`, `cacheRead`, `cacheWrite`.
- cost: `costUsd`, `costSource` (`reported`, `computed`, `notional`, `unknown`), `priceTable` (the table version the cost used).
- stamp: `machine`, `workspace`, `item`, `thread`, `step`. All optional; old rows lack them.

`STEPS` is the closed set for `step`: `chat`, `subagent`, `observe`, `consolidate`, `distill`, `curate`, `graduation`, `tidy`, `other`. `parseUsageEvent` restates the billing of rows stored under the provider id (a metered built-in provider reads as `api`; a plug-in with `ownCredentials` as `subscription`, priced with the reader's price override or the shipped prices when the row has no cost). Restating a plug-in row depends on the plug-in being installed on the machine that reads it: elsewhere, and after it is removed, the row stays under its provider id. For every row, `parseUsageEvent` also drops a stamp field of the wrong type or a `step` outside `STEPS` and keeps the row, so spend is never lost to a bad field. protocol mirrors `STEPS` as `USAGE_STEPS`; a hubd test pins the two equal.

Engine step rows get their `step` from `ENGINE_STEP_TO_STEP` in `packages/usage/src/usage-log.ts`. The engine types it as a total `Record` over its pipeline steps, so a new engine step must choose a value. Examples: `classify` is `observe`, `consolidate` and `workRecord` are `consolidate`, `distill` is `distill`, `workDistill` is `graduation`, `workTidy` is `tidy`, the section and subject steps (`produce`, `contradict`, `matchSubject`, `sectionSummary` and the like) are `curate`, and `workLog` and `workCompact` are `consolidate`. Rows with no `step`, or a stored `other`, are mapped from `use` when summarised (`main` is `chat`, `subagent` and `subagent:<agent>` are `subagent`, `step:<name>` is the name if it is in `STEPS`, else its value in `ENGINE_STEP_TO_STEP`, else `other`). The ledger is not rewritten; the machine poster re-posts each past day whose summary changed.

## Stamping

Chat rows are read from session stores after the turn, so they cannot be stamped when written. The harness records a snapshot `{session, machine, workspace, item, at}` at each turn end (`packages/wolfd/src/wolfd/activity/usage-stamp.ts`, registry in `packages/usage/src/stamp.ts`). The registry file is `<den>/factory/usage-stamps.json`, so a wolfd restart before the ingest loses none. It keeps the last 20 snapshots per session across at most 500 sessions (the session whose newest snapshot is oldest goes first); subagent pins are capped too, and a re-pin moves to the end.

The ingest applies a snapshot to each new row: the first snapshot of that session at or after the row's `ts`, else the latest one if the row is at most 60 s after it; a later row stays unstamped. A rebind between the boundary and the ingest cannot change a row. Fields a row already has are kept. Rows already in the ledger are never rewritten. A session with no snapshot passes through unstamped.

Subagents are pinned at spawn: the child conversation maps to the parent's resolved item, the child's cwd and the machine, for all its rows.

The machine id has one accessor, `machineId()`: `WOLFPACK_MACHINE_ID`, else the OS hostname. workerd sets the variable for each wolfd it spawns from the hub host id when paired. Unpaired, the hostname is used; it can differ from the pack's machine key (ADR 0018).

## Billing

`billingFor` decides, in this order:

- A provider listed by an installed plug-in whose manifest has `"ownCredentials": true` is `subscription` (plug-in estimate). Built-in provider ids in a plug-in's list are ignored, so a folder cannot turn a built-in provider's spend into estimates.
- A built-in (pi-ai) provider sold per token is `api`.
- Flat-rate built-ins (`openai-codex`, `github-copilot`, `opencode-go`, `kimi-coding`, `zai`, `zai-coding-cn`, any `*-token-plan*`) and unknown providers keep their own id, so they show as other. pi-ai has no property that separates plans from metered keys, so this is a list in `usage-log.ts`.

## Prices

One resolver, `resolvePrice`, picks rates in this order: the owner's override, the shipped default table, the pi-ai catalog. A cost the source itself reported (greater than zero) wins before the resolver runs. A model none of them knows is left unpriced: `costSource` is `unknown` and there is no `costUsd`, never zero. Subscription calls are priced as their Anthropic API equivalent and marked `notional`; the rest are `computed`. A plug-in's model that Anthropic does not list is priced only when at least two providers list exactly that model id (ignoring zero-rate plans) and all of them have the same rates; otherwise it is unpriced (for example `gpt-5`, whose resellers differ, or `gpt-5-codex`, which one reseller lists).

- Shipped default: `packages/usage/src/prices/default.ts`, generated by `packages/devtools/src/gen/gen-usage-default-prices.mjs` from the pi-ai catalog (anthropic and openai). Its `version` string (`default@<date> (pi-ai <version> catalog)`) is the `priceTable` stamp. The generator skips models that have context-size tiers, so those resolve through the catalog, which prices tiers. They are stamped `<version>+catalog`.
- Override: `loadPriceOverride(source)` parses a table strictly (unknown keys, missing or negative rates throw) from a value or a getter. The source is pack.yaml `usage.prices` (`{version, models: {<key>: {input, output, cacheRead, cacheWrite}}}`, USD per million; strict, validated by `PackFileSchema`, written through `PATCH /v1/pack`). Only workerd has hub access, so it reads the pack (`GET /v1/pack`) when it starts and hands the table to each wolfd as JSON in `WOLFPACK_USAGE_PRICES` (next to `WOLFPACK_MACHINE_ID`); the wolfd bin passes it to the ingester (`priceOverrideFromEnv`). An unreachable hub or an unreadable table means no override, and a change needs a workerd restart. Limit: because the pack is read once, at start, a workerd that could not reach the hub then posts corrected past days at shipped prices until a later restart that reaches it. Readers price restated old rows with the same table: the ingest, workerd's poster and Pack panel totals, wolfd's thread costs, an all-local hubd (from the pack file) and `wolfpack usage` when `WOLFPACK_USAGE_PRICES` is set in its environment (as in a wolf's shell); elsewhere the shipped prices apply. An override row is stamped `<version>+override:<hash>`.
- Unpriced: summaries count them in `unpriced`; their dollars are not in any total.

Finding (verify 10, section 11): the console's price table has 1599 entries that match the pi-ai catalog one to one, with no rate disagreements. 249 catalog models have context-size tiers that the console table flattens to one rate. That is why the usage default skips tiered models. The console table stays until F17.

## Ingest

The ledger is append-only month files, `<dir>/<YYYY-MM>.jsonl`. `defaultLedgerDir()` is `WOLFPACK_USAGE_DIR`, else `~/.wolfpack/usage`; wolfd, workerd and the CLI share it. `ingestUsage` appends only ids the ledger lacks, under a lock.

wolfd (`packages/wolfd/src/wolfd/ports/usage.ts` (the ingester port)) is the only process that ingests:

- At start, and per finished turn, debounced (5 s default), it ingests its own den only, applying the stamp.
- Before it answers its own usage route (below) it ingests again, so calls logged after the last turn's ingest (memory steps) are counted.
- That ingest, and the one at a start with no backfill source, copy memory steps (engine logs) only. Chat rows take their item and workspace from the turn-end snapshot and are never rewritten, so a copy made mid-turn would store them with none, or the previous turn's. They wait for the turn end. Memory step rows have no session, so no snapshot applies to them.
- At start and then at most hourly, on a turn, it also runs the legacy readers (pi sessions, mirrored stores), filtered to its own wolf. This is the backfill. A mirrored host is a directory under the wolves root holding `<wolf>/den`; `local`, dot, `_`-prefixed and `*.archived*` directories are skipped.
- The hourly launchd job (`com.wolfpack.usage-ingest`) is gone. At wolfd start, `removeLegacyUsageSchedule` boots it out and deletes its plist once, on macOS; it does nothing when the file is absent. Only the wolfd bin enables this cleanup and passes the shared ledger dir; a `startWolf` without them (tests) touches neither `$HOME` nor the shared ledger.
- `wolfpack usage ingest` is removed and errors with a pointer to wolfd; the CLI report no longer ingests first.

## Hub summaries

`packages/usage/src/usage-poster.ts` runs once per machine with the machine token (ADR 0019). 30 s after start and then every hour it builds each UTC day from the machine ledger (`summarizeMachineDays`: all wolves; rows stamped with this machine or unstamped) and each wolf's own answer (below), and posts each day with `usage.record`. A post replaces the machine's day. Today is re-posted every tick; a past day is posted once and again only if its summary changed. Posted days are remembered in `<workerd data dir>/usage-posted.json`. A failed post is logged and retried next tick. Each post and `stop()` are bounded by a 10 s timeout. The poster runs for the production entry only, or when enabled explicitly.

Summary rows are grouped by day, machine, wolf, workspace, step, item and model, and carry `calls`, token counts, `apiUsd`, `notionalUsd`, `otherUsd` and `unpriced`. They are content-free: no session, thread or provider. `summarizeEvents` is shared with hubd.

### Each wolf's totals

A wolf that runs as its own system user writes a ledger the poster cannot read, so on every tick the poster asks each wolf workerd supervises: `GET /v1/wolves/:name/usage?machine=<hub host id>` on the wolfd's socket or port. wolfd first ingests its own den, then answers `{machine, days: [{day, rows}]}` from the ledger it writes to, its own wolf only, rows as in the post body. Rows stamped with the wolfd's own machine id (the hostname when workerd did not spawn it) count as the asking machine. The ledger is streamed, so a long history does not hold wolfd's event loop. The whole history is sent: a late ingest can change any past day.

The route waits for an ingest that began after the request (concurrent requests share one), for at most 10 s, and never for the hourly backfill. A held ledger lock is retried every 250 ms within that limit. On a timeout, a failed ingest or a running backfill it answers from the ledger as it is.

Merge (`packages/usage/src/wolf-cache.ts`):

- One source per wolf and day, never a sum: the wolf's answer or the poster's ledger rows, whichever has more calls (the ledger only grows); a tie goes to the wolf. A day one of them lacks comes from the other.
- Each wolf's answers are kept in `<workerd data dir>/usage-wolves/<wolf>.json`, by the same rule per day. An offline, slow (30 s), failing or older wolfd (no route), or an invalid answer, leaves the kept days in use. A wolf that never answered is counted from the ledger rows only.
- A removed wolf's file stays, so its days survive a re-post. Do not delete the workerd data dir's `usage-wolves` while the hub should keep them.
- Rows for another wolf, and an answer for another machine, are dropped. Files written under another machine id are ignored.
- Limit: if one day's calls of a wolf are split over two ledgers (it moved to its own user that day), only the larger part counts.

A wolf no workerd supervises (its own unit beside a link-only workerd, or a wolfd started by hand) is not asked: it is counted only when it writes the poster's ledger.

Switch: pack.yaml `machines.<id>.usage.hubSummaries` (boolean, default on; absent means on), where `<id>` is this machine's hub host id. The poster reads the pack (`GET /v1/pack`) on every tick, so a change applies within the hour without a restart. `false` sends nothing. If the pack cannot be read the switch stays on and one line is logged.

## Routes

Defined in `packages/protocol/src/v1/usage.ts` and `routes.ts`, served by `packages/hubd/src/services/usage/usage.ts`, called through `usage.list`, `usage.stats` and `usage.record` in `packages/client`.

- `GET /v1/usage`: paged rows; filters `since`, `until` (UTC days, inclusive), `wolf`, `machine`, `workspace`, `item`, `step`.
- `GET /v1/usage/stats?by=`: `by` is `wolf`, `machine`, `workspace`, `step`, `item`, `model`, `day` or `project`; returns groups plus a total. Missing workspace, item or model group as `(none)`.
  `project` is the item's nearest ancestor-or-self of kind feature, else the topmost item of its chain (a parent cycle counts as one project); each group carries `title` (null when unknown). Rows with no item, or an item that no longer exists or is in a domain the caller cannot read, group as `(none)`. Resolved at read time, so moving an item moves its past usage.
- `POST /v1/usage`: body `{machine, day, rows}` (at most 5000 rows, 2 MB). Returns `{rows, replaced}` and emits `usage.summary` (day, machine, row count; no costs).

Auth: the two reads need an owner or device token; a machine (worker) token gets 403. The post takes an owner or device token for any machine, or a worker token only when its host id equals `body.machine`; a worker token without a host id, or any other kind, is refused before the body is read. Wolves act through their host's worker token, so they can post only their own machine's summary, and cannot read.

Storage: `<dataDir>/usage/<YYYY-MM-DD>.json` (or `HUBD_USAGE_DIR`), one file per UTC day, `{v:1, day, machines: {<machine>: {postedAt, rows}}}`, written atomically. Paging uses one code-unit order for sort and cursor. Only a missing file counts as empty: on an unreadable day file a post moves it aside to `.corrupt-<ts>` and answers 409 (a retry succeeds), and reads skip it.

All-local hub: when `localLedgerDir` and `localMachine` are set, reads also include that machine's ledger, summarised on the fly. A stored summary for a (machine, day) wins over the local rows for that pair, so nothing counts twice. `wolfpack hub service install` writes `HUBD_LOCAL_LEDGER_DIR` (`defaultLedgerDir()`) and `HUBD_LOCAL_MACHINE` (`machineId()`) into the launchd plist or systemd unit.

The event type `usage.budget-warning` (soft or hard budget at 80% and 100% of a wolf's per-day limit) is in the event schema; nothing emits it yet.

## Plan limits

### Collection

A provider plug-in's optional `limits()` hook (docs/plugins-design.md) is read by the wolf that loaded it. wolfd serves `GET /v1/wolves/:name/limits` as `{readings}`:

- Concurrent requests share one read, a result is reused for 5 minutes, and a hook still running is never called again. A request waits for a fresh read (at most 20 s), so the hourly poster does not send an hour-old answer.
- A failed read is reported under the provider, label and account of that plug-in's last good one, remembered until wolfd restarts.

workerd asks every wolf it supervises on the usage poster's tick, in parallel with it (25 s per wolf), and posts the combined readings as `{machine, readings}`, replacing the machine's earlier ones. Of readings with the same provider, account and status only the newest is sent, ok ones first within the hub's cap of 32:

- For a wolf that is offline, older or answers something invalid, its last readings are sent again with their original `readAt`, so the hub ages them out. They are kept in memory and forgotten when the wolf is removed from the machine. If no wolf answered, nothing is posted.
- After a workerd restart, while a wolf with nothing remembered is not answering, a post is made only if it holds an ok reading.
- An empty list is posted only when every wolf answered, none has readings and readings had been posted before (`<workerd data dir>/limits-posted`). A machine with no hook posts nothing.
- The `hubSummaries` switch covers limits too. A hub without the route is logged once. Readings and accounts are never logged.

### Hub

A provider plug-in's `limits()` reports a `LimitReading` (`packages/protocol/src/v1/limits.ts`): provider, plan, status, `readAt` and a list of limits. The hub keeps the latest readings of each machine in `<dataDir>/limits.json` (written atomically) and serves one merged view; `usage.limits` and `usage.recordLimits` in `packages/client` call it.

- `POST /v1/limits`: body `{machine, readings}` (at most 32 readings, 256 KB); returns `{readings}`. It replaces that machine's readings, so an empty list clears them. Only the machine's own token may post. A `readAt` ahead of the hub's clock is set to the time of receipt.
- `GET /v1/limits`: returns `{entries}`. Same callers as `/v1/usage/stats`. An entry is a reading without `account`, plus `key`, which stays the same between requests and says nothing about the account. No machine name is returned.

Merge (`packages/hubd/src/services/usage/limits-merge.ts`): ok readings are grouped by provider and account (no account is its own group), and for each limit id the newest one wins. A reading older than 3 hours counts as unavailable. One older than 7 days, or from a machine no longer in the pack, is left out altogether. A provider with no fresh ok reading gets one `unavailable` entry with no limits; otherwise its unavailable readings are not shown. A limit whose `resetsAt` has passed has `usedPercent`, `startsAt` and `resetsAt` null. No entries means no machine has reported a provider.

## CLI

- `wolfpack usage [--since] [--json]`: the local ledger report. It only reads the ledger (restating old rows, see Event).
- `wolfpack usage hub [wolf] [--since 7d|30d|24h|YYYY-MM-DD|all] [--by <dimension>] [--json]`: the hub's summaries through `usage.stats`; `--by` defaults to `wolf`.
- `wolfpack usage context [--since] [--json]`: how much tool-result text landed in the main agent's context versus subagent sessions, read from live session files, not the ledger.

## Not yet

- Hub grouping by `thread`: local-ledger reads only (ADR 0039). Rows are stamped with `thread` at the turn boundary, and old `conv-<id>` rows resolve through wolfd's persisted map at read time (`wolfpack usage --by thread`, `--thread <id>`).
- Budgets: the event type exists; no per-day budget check or emitter.
- Engine step rows carry `machine` only. The engine accepts a `usageStamp` provider, but until one supplies workspace and item they have neither.
- The console's own price table and console usage records stay until F17.

## Design decisions

These are the design decisions as built. Where a decision record in [decisions](decisions/) says otherwise, the record wins.

### Usage

- The item is recorded at call time. The feature is resolved at read time.
- A hard budget refuses new calls and lets the turn finish.
- The price override is pack-level.

### Planned

- An API-billed-only toggle for budgets (budgets count notional cost today).
- Hub totals switched off per machine.
