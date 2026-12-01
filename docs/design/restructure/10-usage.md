# Step 10: Usage

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F10 (groundwork). The full feature comes later. See [14-plan.md](14-plan.md).

Usage is what the pack spends: tokens and cost per model call. This step fixes what is recorded, how it is priced and filtered, what is built now and what comes later.

## 1. Today

**The event.** One `UsageEvent` per model call: id, time, wolf, source, session, use (main, subagent or step), provider, billing, model, tokens, cost and cost source. Engine events are written to a monthly file in the wolf's den (`usage/YYYY-MM.jsonl`); the central ledger is `~/.wolfpack/usage/YYYY-MM.jsonl`. It has no machine, workspace, item or thread field. Durable rows already carry `session: conv-<id>`; engine step rows carry no session.

**Three ingest paths** feed the ledger in the local data folder:
- wolfd, after each turn, with a 5 second debounce (cross-platform, this wolf's den only);
- an hourly launchd job (macOS only, opt-in through `usage install-schedule`);
- the manual `usage ingest` command.

The ingest is idempotent by id and drops "pi twins" (same wolf, same token counts, within 5 s). Because ids dedupe, new fields must be set before the first append: existing rows are never rewritten.

**Two price paths:**
- The engine (`@wolfpack/engine`, which already holds most of the usage code; the CLI's `usage/*` files are re-export shims) prices events at ingest from the model catalog. A reported cost wins. Subscription calls are notional. Models not in the catalog are marked unknown. There is no override.
- The console has a second, generated price table (about 1700 lines, from OpenRouter). It prices console chat turns at read time, from a different source and a different record type. The two can disagree.

**Aggregation** is already pure. It groups by wolf, model, billing, source, use and day. Each row splits API, notional and other cost, and counts unpriced calls.

**Built today:**
- `wolfpack usage`: calls, tokens, API, notional and other dollars, and an unpriced count. Flags: `--since`, `--by wolf|model|billing|source|use|day`, `--json`, `--no-ingest`.
- `usage context`.
- The post-turn ingest and the hourly job. `ingestUsageQuietly` in the CLI has no callers (dead code, deleted in F10).
- The console's per-turn, per-session and per-job cost, in its own store.
- A filter object with `since` and `wolf` only.

**Not built:**
- Hub: no usage route, and nothing syncs. (`/v1/activity` carries an optional `tokens` count per event, no model, provider or cost.)
- **No usage dashboard in the repo** (the repo has none; the outside one could not be checked from here). The one the owner uses lives outside it (`frames/usage-dashboard`: a Python refresh script and an HTML template).
  - Controls: tabs, a multi-select wolf picker and a range picker.
  - Cards: per-day tokens and cost, by wolf (ignores the filter), model mix, by model, by group, 5-hour windows, weekly mix, plan-limit probe, heatmaps, active hours, and GitHub dollars per commit.
  - It has no workspace, feature, item, step, thread or machine view.
  - The console version replaces it later (section 5).

**Size:** the November ledger is about 105k rows.

**Why it matters (report for 23 to 29 November, $953 notional):** 200k-context threads plus one expensive model came to about $700, since fixed. Spend runs at $26 to $71 a day. Memory came to $24.5 a week. Conclusion: do not build a 1-hour cache.

## 2. What the record gains

Old rows stay valid and are not rewritten. New fields:
- machine, thread, workspace, item (optional);
- step: chat, subagent, observe, consolidate, distill, curate, graduation, tidy or other (`tidy` is the graduation Record tidy of step 8, which is new);
- a price table version.

Subagent calls inherit the parent's item. The data path exists: the parent's bound task is already passed to the child at spawn.

**One stamping rule.** The harness stamps machine, workspace, item and thread on the event at the turn boundary, before the debounced ingest runs. Ingest only dedupes and prices. A rebind between the call and the turn boundary is not an issue because the stamp happens at the boundary.

**Price table as data.** A shipped default plus an owner override, in front of the model catalog. It lives in pack-level settings, not workspace settings, because prices are per model and models are pack-wide. Unpriced calls show a visible count and are never silently zero.

## 3. Filters

| Filter | State today | Plan |
|---|---|---|
| wolf, model, since | work today | keep |
| until | easy | add |
| step | partial, via `use` | new field |
| thread | durable rows carry `session: conv-<id>` already; engine step rows carry none | new `thread` field. Old durable rows get it at read time from `conv-<id>` (a lookup, no rewrite of ledger rows); new rows are stamped at the turn boundary (owner decision 2026-12-01). The lookup needs thread identity from F13 |
| machine, workspace, item | missing | new fields, stamped at call time |
| feature | not stored | resolved at read time (section 4) |

CLI: `wolfpack usage --by step|workspace|item|feature|model|wolf`.

## 4. Feature roll-up

- The item is recorded at call time. The binding is a durable file (`active-task.json` per conversation) but holds the current binding only, with no history, so the item cannot be backfilled later.
- The feature is not stored. It is resolved at read time, through the work parent chain: a hub query, `GET /v1/usage?by=feature`.
- Subagent calls count under the parent's item.

## 5. Groundwork now and the full feature later

**Groundwork now, inside the restructure (about 6 tasks):**
1. Event fields (section 2).
2. Step tagging, and call-time stamping of machine, workspace, item and thread.
3. One price source, with a pack-level override and a table version.
4. One ingest path: wolfd after each turn, then `POST /v1/usage` for the hub summary. The legacy readers (pi-session and mirrored-store, with the pi-twin dedupe) are kept for backfill and run only from wolfd (owner decision 2026-12-01). The hourly launchd job is dropped. This is an F10 task and includes `usage install-schedule` and `uninstall-schedule`, `usage-schedule.ts`, their tests, an uninstall step for the installed `com.wolfpack.usage-ingest` plist on existing Macs, and deleting the dead `ingestUsageQuietly`.
5. The `@wolfpack/usage` library: schema, prices, ledger, aggregate, budget. Most of it already exists in `@wolfpack/engine`; this is a consolidation of that and the CLI shims, plus the shared `estimate()`. Where budget enforcement runs (machine or hub) is decided before this task (section 6).
6. The `GET /v1/usage` shape on the local ledger.

The ingest path to the hub is `POST /v1/usage` (one path, F10).

**Full feature later, as its own feature (about 12 to 14 tasks):**
- the console dashboard, replacing the one outside the repo (about 4 with the removal below);
- usage views (this feature is post-cutover, not part of F10), including cost on wolves and machines, which 11 also defers;
- console chat and job usage records (`ChatRecord.turns`, `JobRecord.usage`): they stay in the console's own store until this feature maps them into the shared ledger, so until then `wolfpack usage` and the console count different populations;
- removing the console's own price table, `scripts/sync-pricing.ts` and its test (1 to 2);
- feature roll-up (2);
- CLI flags (1);
- budgets (3);
- hub totals (2);
- estimates (2).

**If the groundwork is skipped:** history is permanently unattributable, Memory and KB steps go untagged, the two price paths keep disagreeing, and budgets would need a later migration. (Linux is not blind today: wolfd ingest is cross-platform; only the hourly job and the pi launcher sessions are Mac-only.)

## 6. Budgets

Budgets belong to the later feature, but the groundwork keeps room for them.
- **Hard:** refuses new calls, lets the running turn finish, and shows a banner. Background steps check before they start.
- **Soft:** a `usage.budget-warning` event at 80% and 100%.
- **Counted cost:** notional subscription cost, labelled as such, with an "API-billed only" toggle.
- The hub holds the budget against the sum of a wolf's machines.
- Per wolf, the budget is `{mode: none|soft|hard, perDay}` (step 3). The default is `none`.
- **Estimates:** one `estimate()` is shared by the Memory and Knowledge plan routes (`GET .../memory/plan` in step 8 and `GET /v1/kb/curation/plan` in step 9, both new). It gives a range.

## 7. Sync

- Rows stay local, on the machine.
- A daily summary per wolf, machine, workspace and step goes to the hub with `POST /v1/usage`. It is on by default, and can be switched off per machine. (`/v1/activity` stays the content-free live pack-map channel and carries no usage.)
- `GET /v1/usage` reads it.

## 8. All-local

The same routes run. The local hub reads the local ledger.

## 9. Core and optional parts

Recording is core: the library, the ledger and prices. Budgets, warnings and hub summaries are optional and plugin-shaped, so they can be turned off.

## 10. Decisions

Settled by the owner on 2026-11-30:
1. Groundwork now, the full feature later (sections 5 and 6).
2. The item is recorded at call time. The feature is resolved at read time.
3. A hard budget refuses new calls and lets the turn finish.
4. Budgets count notional cost, with an API-billed-only toggle.
5. Hub totals are on, and can be switched off per machine.
6. The price override is pack-level.

## Verified against code

Date: 2026-12-01. Report: `verify/10.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- The `thread` claim was wrong: durable rows already carry `session: conv-<id>`. Old rows get `thread` at read time with no rewrite (owner answer); new rows are stamped at the turn boundary, one rule for all four stamped fields.
- One ingest path: wolfd, then `POST /v1/usage`. Legacy readers are kept for backfill and run from wolfd only; the hourly job removal is an F10 task with its plist uninstall; `ingestUsageQuietly` is deleted.
- Console chat and job usage records are named in section 5 as part of the later post-cutover usage-views feature. Usage views and the plugin system are post-cutover.
- The binding is described as a durable current-only file, "Linux is blind" is dropped, `@wolfpack/usage` is noted as mostly existing in the engine, and `tidy` is marked as step 8's new surface.
- Reconciled with 11: cost on wolves and machines is deferred to the post-cutover usage views.

Open for the build:
- Where budget enforcement runs, machine (local ledger) or hub; a daily summary cannot refuse calls in real time. Decide before task 5 (F10).
- Per-machine switch versus plugin toggle for hub summaries, and which wins (F10, F5).
- Whether the hub summary carries `item`, so `by=feature` works across machines (F10).
- A pack-level ledger location and migration of the hardcoded `~/.wolfpack/usage` path (F10).
- The `conv-<id>` to thread-id lookup depends on thread identity (F13).

## 11. Unread

Check these at build time:
- the pi-ai catalog numbers against the console price table (not diffed; disagreement is plausible but unmeasured);
- the dashboard's refresh script and template in detail.
